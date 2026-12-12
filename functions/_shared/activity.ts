import type { Env, Topic } from "./topics";

/**
 * Rolling reply-velocity snapshots updated on every refreshTopics() run.
 * Stored in its own KV key so `/topics.json` keeps its exact legacy shape.
 */
export const ACTIVITY_KEY = "activity.json";

/** Rolling window over which reply deltas are accumulated (3 hours). */
export const ACTIVITY_WINDOW_MS = 3 * 60 * 60 * 1000;
const MAX_ACTIVITY_SAMPLES = 12;
const DEFAULT_SAMPLE_SPAN_MINUTES = 30;
const HOUR_MS = 60 * 60 * 1000;

export interface ActivitySample {
  at: string;
  deltas: Record<string, number>;
}

export interface TopicActivitySummary {
  replies_recent: number;
  replies_last: number;
  replies_per_hour: number;
}

export interface ActivityDocument {
  updated_at: string | null;
  window_minutes: number;
  samples: ActivitySample[];
  topics: Record<string, TopicActivitySummary>;
}

export interface PublicActivityDocument {
  updated_at: string | null;
  window_minutes: number;
  topics: Record<string, TopicActivitySummary>;
}

export function emptyActivityDocument(): ActivityDocument {
  return {
    updated_at: null,
    window_minutes: 0,
    samples: [],
    topics: {},
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses stored activity JSON, tolerating missing or corrupt KV data. */
export function parseActivity(raw: string | null): ActivityDocument {
  if (!raw) return emptyActivityDocument();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return emptyActivityDocument();

    const samples: ActivitySample[] = [];
    if (Array.isArray(parsed.samples)) {
      for (const entry of parsed.samples) {
        if (!isPlainObject(entry) || typeof entry.at !== "string" || !Number.isFinite(Date.parse(entry.at))) continue;
        if (!isPlainObject(entry.deltas)) continue;
        const deltas: Record<string, number> = {};
        for (const [id, count] of Object.entries(entry.deltas)) {
          if (typeof count === "number" && Number.isFinite(count) && count > 0) {
            deltas[id] = Math.floor(count);
          }
        }
        samples.push({ at: entry.at, deltas });
      }
    }

    const topics: Record<string, TopicActivitySummary> = {};
    if (isPlainObject(parsed.topics)) {
      for (const [id, entry] of Object.entries(parsed.topics)) {
        if (!isPlainObject(entry)) continue;
        const replies_recent = typeof entry.replies_recent === "number" && Number.isFinite(entry.replies_recent)
          ? Math.max(0, Math.floor(entry.replies_recent))
          : 0;
        const replies_last = typeof entry.replies_last === "number" && Number.isFinite(entry.replies_last)
          ? Math.max(0, Math.floor(entry.replies_last))
          : 0;
        const replies_per_hour = typeof entry.replies_per_hour === "number" && Number.isFinite(entry.replies_per_hour)
          ? Math.max(0, Math.round(entry.replies_per_hour * 10) / 10)
          : 0;
        if (replies_recent > 0) {
          topics[id] = { replies_recent, replies_last, replies_per_hour };
        }
      }
    }

    return {
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : null,
      window_minutes: typeof parsed.window_minutes === "number" && Number.isFinite(parsed.window_minutes)
        ? Math.max(0, Math.round(parsed.window_minutes))
        : 0,
      samples,
      topics,
    };
  } catch {
    return emptyActivityDocument();
  }
}

/** Strips internal per-refresh samples for the public `/activity.json` payload. */
export function toPublicActivity(doc: ActivityDocument): PublicActivityDocument {
  return {
    updated_at: doc.updated_at,
    window_minutes: doc.window_minutes,
    topics: doc.topics,
  };
}

/**
 * Computes reply deltas between `previousTopics` and `nextTopics`, appends the
 * sample to the rolling 3-hour window, prunes expired samples and aged-out
 * topics, and returns the aggregated ActivityDocument.
 */
export function recordReplyActivity(
  previousDoc: ActivityDocument,
  previousTopics: Topic[],
  nextTopics: Topic[],
  now = new Date(),
): ActivityDocument {
  const nowMs = now.getTime();
  const prevRepliesById = new Map<number, number>();
  for (const topic of previousTopics) {
    prevRepliesById.set(topic.topic_id, Math.max(0, Number(topic.total_replies) || 0));
  }

  const liveIds = new Set<string>();
  const deltas: Record<string, number> = {};
  for (const topic of nextTopics) {
    const id = String(topic.topic_id);
    liveIds.add(id);
    const nextReplies = Math.max(0, Number(topic.total_replies) || 0);
    if (prevRepliesById.has(topic.topic_id)) {
      const delta = nextReplies - (prevRepliesById.get(topic.topic_id) ?? 0);
      if (delta > 0) deltas[id] = delta;
    } else if (nextReplies > 0) {
      // Brand-new topic posted within the rolling window: count its initial burst immediately.
      const postedMs = Date.parse(topic.post_time || "");
      if (Number.isFinite(postedMs) && nowMs - postedMs >= 0 && nowMs - postedMs <= ACTIVITY_WINDOW_MS) {
        deltas[id] = nextReplies;
      }
    }
  }

  const keptSamples = [...previousDoc.samples, { at: now.toISOString(), deltas }]
    .filter((sample) => {
      const time = Date.parse(sample.at);
      return Number.isFinite(time) && nowMs - time >= 0 && nowMs - time <= ACTIVITY_WINDOW_MS;
    })
    .slice(-MAX_ACTIVITY_SAMPLES);

  const earliestMs = keptSamples.length > 0 ? Date.parse(keptSamples[0].at) : nowMs;
  const elapsedMinutes = keptSamples.length >= 2
    ? Math.round((nowMs - earliestMs) / 60_000) + DEFAULT_SAMPLE_SPAN_MINUTES
    : DEFAULT_SAMPLE_SPAN_MINUTES;
  const windowMinutes = Math.max(DEFAULT_SAMPLE_SPAN_MINUTES, Math.min(180, elapsedMinutes));
  const windowHours = windowMinutes / 60;

  const totals = new Map<string, number>();
  for (const sample of keptSamples) {
    for (const [id, count] of Object.entries(sample.deltas)) {
      if (!liveIds.has(id) || count <= 0) continue;
      totals.set(id, (totals.get(id) ?? 0) + count);
    }
  }

  const topics: Record<string, TopicActivitySummary> = {};
  for (const [id, replies_recent] of totals.entries()) {
    topics[id] = {
      replies_recent,
      replies_last: deltas[id] ?? 0,
      replies_per_hour: Math.round((replies_recent / windowHours) * 10) / 10,
    };
  }

  return {
    updated_at: now.toISOString(),
    window_minutes: windowMinutes,
    samples: keptSamples,
    topics,
  };
}

export async function readActivity(env: Env): Promise<ActivityDocument> {
  return parseActivity(await env.TOPICS_KV.get(ACTIVITY_KEY));
}

export async function writeActivity(env: Env, doc: ActivityDocument): Promise<void> {
  await env.TOPICS_KV.put(ACTIVITY_KEY, JSON.stringify(doc));
}

/**
 * Ranks how actively a topic is being discussed right now (used by MCP
 * `search_deals` with `sort="buzzing"`). Mirrors the frontend's
 * `getDiscussionBuzz` logic: prefers observed Worker reply deltas and falls
 * back to recency + lifetime reply velocity.
 */
export function topicBuzzScore(topic: Topic, activity?: ActivityDocument, now = new Date()): number {
  const nowMs = now.getTime();
  const lastMs = Date.parse(topic.last_post_time || topic.post_time || "");
  if (!Number.isFinite(lastMs)) return 0;
  const lastReplyHours = Math.max(nowMs - lastMs, 0) / HOUR_MS;
  if (lastReplyHours > 3) return 0;

  const entry = activity?.topics[String(topic.topic_id)];
  if (entry && entry.replies_recent > 0) {
    const recencyWeight = 1 / (1 + lastReplyHours);
    return entry.replies_recent * 2 + entry.replies_last * 3 + entry.replies_per_hour * recencyWeight;
  }

  const totalReplies = Math.max(0, Number(topic.total_replies) || 0);
  if (totalReplies < 5) return 0;
  const postMs = Date.parse(topic.post_time || "");
  const ageHours = Number.isFinite(postMs) ? Math.max(nowMs - postMs, 0) / HOUR_MS : lastReplyHours;
  const rate = totalReplies / Math.max(ageHours, 0.5);
  return (rate * 3 + Math.log2(totalReplies + 1)) / (1 + lastReplyHours);
}
