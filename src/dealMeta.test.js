import { describe, expect, it } from "vitest";

import {
  formatDealAge,
  formatDealExpiry,
  getDealStatus,
  getDiscussionBuzz,
  getFreshnessStatus,
  getVoteBreakdown,
} from "./dealMeta.js";

const NOW = Date.parse("2026-08-11T12:00:00Z");

describe("formatDealAge", () => {
  it("formats recent deals compactly", () => {
    expect(formatDealAge("2026-08-11T11:30:00Z", NOW)).toBe("<1h");
    expect(formatDealAge("2026-08-10T08:00:00Z", NOW)).toBe("1d");
  });

  it("formats month and year scale ages", () => {
    expect(formatDealAge("2026-06-01T12:00:00Z", NOW)).toBe("2mo");
    expect(formatDealAge("2024-01-11T12:00:00Z", NOW)).toBe("2y 7mo");
  });

  it("handles missing or invalid timestamps", () => {
    expect(formatDealAge(undefined, NOW)).toBe("—");
    expect(formatDealAge("not-a-date", NOW)).toBe("—");
  });
});

describe("getFreshnessStatus", () => {
  it("classifies fresh, active, aging, and stale activity", () => {
    expect(getFreshnessStatus("2026-08-11T11:00:00Z", NOW).key).toBe("fresh");
    expect(getFreshnessStatus("2026-08-07T12:00:00Z", NOW).key).toBe("active");
    expect(getFreshnessStatus("2026-07-20T12:00:00Z", NOW).key).toBe("aging");
    expect(getFreshnessStatus("2026-06-01T12:00:00Z", NOW).key).toBe("stale");
  });

  it("returns unknown when activity is unavailable", () => {
    expect(getFreshnessStatus(undefined, NOW)).toEqual({
      key: "unknown",
      label: "Unknown",
      icon: "help_outline",
      description: "No activity timestamp available",
    });
  });
});

// Local wall-clock time, so date-only expiries (end of local day) test the same in any TZ.
const LOCAL_NOON = new Date(2026, 7, 11, 12, 0, 0).getTime();

describe("formatDealExpiry", () => {
  it("returns null for missing or invalid expiries", () => {
    expect(formatDealExpiry(undefined, LOCAL_NOON)).toBeNull();
    expect(formatDealExpiry("", LOCAL_NOON)).toBeNull();
    expect(formatDealExpiry("not-a-date", LOCAL_NOON)).toBeNull();
    expect(formatDealExpiry("2026-02-30", LOCAL_NOON)).toBeNull();
  });

  it("marks past expiries as expired", () => {
    expect(formatDealExpiry("2026-08-10", LOCAL_NOON)).toMatchObject({ label: "Expired", urgency: "expired" });
    expect(formatDealExpiry("2026-08-10", LOCAL_NOON).title).toBe("Expired Mon, Aug 10, 2026");
    const anHourAgo = new Date(LOCAL_NOON - 60 * 60 * 1000).toISOString();
    expect(formatDealExpiry(anHourAgo, LOCAL_NOON).urgency).toBe("expired");
  });

  it("treats a date-only expiry as valid through the end of that day", () => {
    expect(formatDealExpiry("2026-08-11", LOCAL_NOON)).toEqual({
      label: "Today",
      urgency: "urgent",
      title: "Expires Tue, Aug 11, 2026",
    });
    const lateEvening = new Date(2026, 7, 11, 23, 59).getTime();
    expect(formatDealExpiry("2026-08-11", lateEvening).label).toBe("Today");
  });

  it("labels timestamps under 24h away in hours", () => {
    const inFiveHours = new Date(LOCAL_NOON + 4.5 * 60 * 60 * 1000).toISOString();
    expect(formatDealExpiry(inFiveHours, LOCAL_NOON)).toMatchObject({ label: "<5h", urgency: "urgent" });
    const inMinutes = new Date(LOCAL_NOON + 10 * 60 * 1000).toISOString();
    expect(formatDealExpiry(inMinutes, LOCAL_NOON).label).toBe("<1h");
  });

  it("labels one to three days out as soon", () => {
    expect(formatDealExpiry("2026-08-12", LOCAL_NOON)).toMatchObject({ label: "in 1d", urgency: "soon" });
    expect(formatDealExpiry("2026-08-14", LOCAL_NOON)).toMatchObject({ label: "in 3d", urgency: "soon" });
    const inTwoDays = new Date(LOCAL_NOON + 50 * 60 * 60 * 1000).toISOString();
    expect(formatDealExpiry(inTwoDays, LOCAL_NOON)).toMatchObject({ label: "in 2d", urgency: "soon" });
  });

  it("shows the date for expiries more than three days out", () => {
    expect(formatDealExpiry("2026-08-15", LOCAL_NOON)).toMatchObject({ label: "Aug 15", urgency: "normal" });
    expect(formatDealExpiry("2026-12-31", LOCAL_NOON)).toEqual({
      label: "Dec 31",
      urgency: "normal",
      title: "Expires Thu, Dec 31, 2026",
    });
  });
});

describe("getVoteBreakdown", () => {
  it("summarizes up and down votes", () => {
    expect(getVoteBreakdown({ Votes: { total_up: 410, total_down: 8 } })).toEqual({
      up: 410,
      down: 8,
      total: 418,
      ratio: 98,
      label: "↑410 ↓8",
      isControversial: false,
    });
  });

  it("falls back to legacy lowercase votes", () => {
    expect(getVoteBreakdown({ votes: { total_up: 3, total_down: 1 } })).toMatchObject({ up: 3, down: 1, ratio: 75 });
  });

  it("flags controversial deals only with enough votes", () => {
    expect(getVoteBreakdown({ Votes: { total_up: 6, total_down: 4 } }).isControversial).toBe(true);
    expect(getVoteBreakdown({ Votes: { total_up: 7, total_down: 3 } }).isControversial).toBe(false);
    expect(getVoteBreakdown({ Votes: { total_up: 2, total_down: 7 } }).isControversial).toBe(false);
  });

  it("handles missing or malformed votes", () => {
    const empty = { up: 0, down: 0, total: 0, ratio: null, label: "—", isControversial: false };
    expect(getVoteBreakdown({})).toEqual(empty);
    expect(getVoteBreakdown(undefined)).toEqual(empty);
    expect(getVoteBreakdown({ Votes: { total_up: "x", total_down: -2 } })).toEqual(empty);
  });
});

describe("getDiscussionBuzz & getDealStatus", () => {
  it("flags deals with a real reply delta burst as Hot", () => {
    const topic = {
      topic_id: 1,
      total_replies: 400,
      post_time: "2026-08-01T12:00:00Z",
      last_post_time: "2026-08-11T11:50:00Z",
    };
    const status = getDealStatus(topic, { replies_recent: 18, replies_last: 9, replies_per_hour: 18 }, NOW);
    expect(status).toMatchObject({
      key: "hot",
      label: "Hot",
      icon: "local_fire_department",
      detail: "+18",
    });
    expect(status.description).toContain("+18 replies recently");
  });

  it("falls back to reply velocity + recency when no activity deltas exist", () => {
    const fastNew = {
      topic_id: 2,
      total_replies: 20,
      post_time: "2026-08-11T10:00:00Z",
      last_post_time: "2026-08-11T11:50:00Z",
    };
    expect(getDealStatus(fastNew, null, NOW)).toMatchObject({ key: "hot", label: "Hot", detail: "" });

    // Quiet recent thread stays Fresh, not Hot
    const quiet = {
      topic_id: 3,
      total_replies: 3,
      post_time: "2026-08-11T09:00:00Z",
      last_post_time: "2026-08-11T11:30:00Z",
    };
    expect(getDealStatus(quiet, null, NOW).key).toBe("fresh");

    // Busy yesterday, silent for 8 hours -> Fresh, not Hot right now
    const cooled = {
      topic_id: 4,
      total_replies: 150,
      post_time: "2026-08-10T12:00:00Z",
      last_post_time: "2026-08-11T04:00:00Z",
    };
    expect(getDiscussionBuzz(cooled, { replies_recent: 20, replies_last: 0, replies_per_hour: 10 }, NOW).isHot).toBe(false);
    expect(getDealStatus(cooled, null, NOW).key).toBe("fresh");
  });

  it("marks aged-off pinned snapshots as Off feed", () => {
    expect(getDealStatus({ _pinnedOffFeed: true }, null, NOW)).toMatchObject({
      key: "off-feed",
      label: "Off feed",
    });
  });
});
