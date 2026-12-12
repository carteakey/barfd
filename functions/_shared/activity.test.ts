import { describe, expect, it } from "vitest";
import {
  emptyActivityDocument,
  parseActivity,
  recordReplyActivity,
  toPublicActivity,
  topicBuzzScore,
} from "./activity";
import type { Topic } from "./topics";

function topic(overrides: Partial<Topic> = {}): Topic {
  return {
    topic_id: 1,
    forum_id: 9,
    title: "Deal",
    total_views: 100,
    total_replies: 10,
    web_path: "/deal-1/",
    post_time: "2026-12-12T10:00:00Z",
    last_post_time: "2026-12-12T11:55:00Z",
    score: 5,
    ...overrides,
  };
}

describe("activity rolling reply tracker", () => {
  it("records reply deltas across refreshes, counts brand-new bursts, and prunes expired samples", () => {
    const t0 = new Date("2026-12-12T10:00:00Z");
    const t1 = new Date("2026-12-12T10:30:00Z");
    const t2 = new Date("2026-12-12T11:00:00Z");
    const tLate = new Date("2026-12-12T14:30:00Z");

    const initialTopics = [
      topic({ topic_id: 1, total_replies: 50, post_time: "2026-12-01T00:00:00Z" }),
      topic({ topic_id: 2, total_replies: 10, post_time: "2026-12-05T00:00:00Z" }),
    ];

    // Refresh 1: topic 1 gained 12 replies; topic 3 is brand-new within 3h with 15 replies; topic 4 is old and newly discovered (ignored)
    const after1 = recordReplyActivity(
      emptyActivityDocument(),
      initialTopics,
      [
        topic({ topic_id: 1, total_replies: 62, post_time: "2026-12-01T00:00:00Z" }),
        topic({ topic_id: 2, total_replies: 10, post_time: "2026-12-05T00:00:00Z" }),
        topic({ topic_id: 3, total_replies: 15, post_time: t0.toISOString() }),
        topic({ topic_id: 4, total_replies: 200, post_time: "2026-11-01T00:00:00Z" }),
      ],
      t1,
    );
    expect(after1.topics["1"]).toEqual({ replies_recent: 12, replies_last: 12, replies_per_hour: 24 });
    expect(after1.topics["3"]).toEqual({ replies_recent: 15, replies_last: 15, replies_per_hour: 30 });
    expect(after1.topics["2"]).toBeUndefined();
    expect(after1.topics["4"]).toBeUndefined();

    // Refresh 2: topic 1 gains 6 more; topic 3 ages off feed (pruned from topics map)
    const after2 = recordReplyActivity(
      after1,
      [
        topic({ topic_id: 1, total_replies: 62 }),
        topic({ topic_id: 3, total_replies: 15 }),
      ],
      [topic({ topic_id: 1, total_replies: 68 })],
      t2,
    );
    expect(after2.window_minutes).toBe(60);
    expect(after2.topics["1"]).toEqual({ replies_recent: 18, replies_last: 6, replies_per_hour: 18 });
    expect(after2.topics["3"]).toBeUndefined();

    // Refresh >3h later prunes the old samples
    const afterLate = recordReplyActivity(
      after2,
      [topic({ topic_id: 1, total_replies: 68 })],
      [topic({ topic_id: 1, total_replies: 70 })],
      tLate,
    );
    expect(afterLate.samples).toHaveLength(1);
    expect(afterLate.topics["1"]).toEqual({ replies_recent: 2, replies_last: 2, replies_per_hour: 4 });
    expect(toPublicActivity(afterLate)).toEqual({
      updated_at: tLate.toISOString(),
      window_minutes: 30,
      topics: afterLate.topics,
    });
  });

  it("tolerates empty or corrupt KV data in parseActivity", () => {
    expect(parseActivity(null)).toEqual(emptyActivityDocument());
    expect(parseActivity("{oops")).toEqual(emptyActivityDocument());
    expect(parseActivity("[]")).toEqual(emptyActivityDocument());
  });

  it("ranks actively spiking threads above stale high-reply threads in topicBuzzScore", () => {
    const now = new Date("2026-12-12T12:00:00Z");
    const buzzing = topic({ topic_id: 10, total_replies: 40, last_post_time: "2026-12-12T11:55:00Z" });
    const quietOld = topic({ topic_id: 20, total_replies: 900, last_post_time: "2026-12-12T06:00:00Z" });
    const activity = {
      updated_at: now.toISOString(),
      window_minutes: 60,
      samples: [],
      topics: { 10: { replies_recent: 22, replies_last: 10, replies_per_hour: 22 } },
    };

    expect(topicBuzzScore(buzzing, activity, now)).toBeGreaterThan(0);
    expect(topicBuzzScore(quietOld, activity, now)).toBe(0);
  });
});
