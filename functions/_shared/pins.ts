import type { Env } from "./topics";

/**
 * Pinned deals shared by `/api/pins` (browser sync) and the MCP pin tools.
 * Both read and write the same KV key, so a deal pinned from the browser shows
 * up in MCP and on other devices after sync, and vice versa.
 */
export const PINS_KEY = "barfd:pins:v1";

/** Hard cap on stored pins: the whole list is one KV value rewritten on every change. */
export const MAX_PINNED_DEALS = 500;

const MAX_TEXT_LENGTH = 500;

export interface PinnedDeal {
  topic_id: string;
  title: string;
  dealer?: string;
  thread_url?: string;
  offer_url?: string;
  score?: number;
  pinned_at: string;
  updated_at: string;
}

export type ValidationOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

type Fields = Record<string, unknown>;

function isPlainObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function optionalText(name: string) {
  return (value: unknown) => {
    if (value === null || value === "") return { value: undefined };
    if (typeof value !== "string") return { error: `${name} must be a string` };
    if (value.length > MAX_TEXT_LENGTH) return { error: `${name} must be at most ${MAX_TEXT_LENGTH} characters` };
    return { value: value.trim() || undefined };
  };
}

function optionalUrl(name: string) {
  return (value: unknown) => {
    if (value === null || value === "") return { value: undefined };
    if (typeof value !== "string" || !isHttpUrl(value.trim())) return { error: `${name} must be an http(s) URL` };
    return { value: value.trim() };
  };
}

/** Per-field validators for client-settable pin fields. */
const FIELD_RULES: Record<string, (value: unknown) => { value: unknown } | { error: string }> = {
  topic_id: (value) => {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return { value: String(value) };
    if (typeof value === "string" && /^\d+$/.test(value.trim())) return { value: value.trim() };
    return { error: "topic_id must be a numeric RFD topic ID" };
  },
  title: (value) => {
    if (typeof value !== "string" || !value.trim()) return { error: "title is required" };
    if (value.length > MAX_TEXT_LENGTH) return { error: `title must be at most ${MAX_TEXT_LENGTH} characters` };
    return { value: value.trim() };
  },
  dealer: optionalText("dealer"),
  thread_url: optionalUrl("thread_url"),
  offer_url: optionalUrl("offer_url"),
  score: (value) => {
    if (value === null || value === "") return { value: undefined };
    if (typeof value !== "number" || !Number.isFinite(value)) return { error: "score must be a finite number" };
    return { value: Math.round(value) };
  },
};

export const EDITABLE_PIN_FIELDS = Object.keys(FIELD_RULES);

function validateFields(input: Fields): ValidationOutcome<Fields> {
  const fields: Fields = {};
  for (const key of EDITABLE_PIN_FIELDS) {
    if (!(key in input) || input[key] === undefined) continue;
    const result = FIELD_RULES[key](input[key]);
    if ("error" in result) return { ok: false, error: result.error };
    fields[key] = result.value;
  }
  return { ok: true, value: fields };
}

function compact(item: PinnedDeal): PinnedDeal {
  return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as unknown as PinnedDeal;
}

/** Builds a new pinned deal from client input, setting server timestamps. */
export function createPinnedDeal(input: unknown, now = new Date()): ValidationOutcome<PinnedDeal> {
  if (!isPlainObject(input)) return { ok: false, error: "pinned deal must be an object" };
  const validated = validateFields(input);
  if (!validated.ok) return validated;
  const fields = validated.value;

  if (fields.topic_id === undefined) return { ok: false, error: "topic_id must be a numeric RFD topic ID" };
  if (fields.title === undefined) return { ok: false, error: "title is required" };

  const timestamp = now.toISOString();
  return {
    ok: true,
    value: compact({
      ...fields,
      pinned_at: timestamp,
      updated_at: timestamp,
    } as PinnedDeal),
  };
}

/**
 * Validates a stored or browser-uploaded pinned deal, preserving valid client
 * timestamps and filling missing ones so sync stays consistent across devices.
 */
export function normalizePinnedDeal(input: unknown, now = new Date()): ValidationOutcome<PinnedDeal> {
  if (!isPlainObject(input)) return { ok: false, error: "pinned deal must be an object" };
  const created = createPinnedDeal(input, now);
  if (!created.ok) return created;

  const timestamp = now.toISOString();
  const pinnedAt = isTimestamp(input.pinned_at) ? input.pinned_at : timestamp;
  const updatedAt = isTimestamp(input.updated_at) ? input.updated_at : pinnedAt;
  return { ok: true, value: { ...created.value, pinned_at: pinnedAt, updated_at: updatedAt } };
}

/** Validates an uploaded list, reporting the first bad item by index. */
export function normalizePinnedDeals(input: unknown, now = new Date()): ValidationOutcome<PinnedDeal[]> {
  if (!Array.isArray(input)) return { ok: false, error: "items must be an array" };
  if (input.length > MAX_PINNED_DEALS) {
    return { ok: false, error: `at most ${MAX_PINNED_DEALS} pinned deals can be stored` };
  }
  const items: PinnedDeal[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of input.entries()) {
    const result = normalizePinnedDeal(raw, now);
    if (!result.ok) return { ok: false, error: `items[${index}]: ${result.error}` };
    if (seen.has(result.value.topic_id)) {
      return { ok: false, error: `items[${index}]: duplicate topic_id ${result.value.topic_id}` };
    }
    seen.add(result.value.topic_id);
    items.push(result.value);
  }
  return { ok: true, value: items };
}

/**
 * Merges an uploaded list into the stored one by `topic_id`; on a conflict the
 * copy with the later `updated_at` wins (ties keep `incoming`). Items only on
 * the server are kept unless the caller sends `DELETE` or `PUT { replace: true }`.
 */
export function mergePinnedDeals(stored: PinnedDeal[], incoming: PinnedDeal[]): PinnedDeal[] {
  const merged = new Map(stored.map((item) => [item.topic_id, item]));
  for (const item of incoming) {
    const existing = merged.get(item.topic_id);
    if (!existing || Date.parse(item.updated_at) >= Date.parse(existing.updated_at)) {
      merged.set(item.topic_id, item);
    }
  }
  return [...merged.values()];
}

/** Most recently pinned first, breaking ties deterministically by topic_id. */
export function sortPinnedDeals(items: PinnedDeal[]): PinnedDeal[] {
  return [...items].sort((a, b) =>
    b.pinned_at.localeCompare(a.pinned_at) || a.topic_id.localeCompare(b.topic_id));
}

/** Reads stored pins, dropping unreadable entries rather than failing the request. */
export async function readPinnedDeals(env: Env): Promise<PinnedDeal[]> {
  const raw = await env.TOPICS_KV.get(PINS_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const items: PinnedDeal[] = [];
    for (const entry of parsed) {
      const result = normalizePinnedDeal(entry);
      if (!result.ok || seen.has(result.value.topic_id)) continue;
      seen.add(result.value.topic_id);
      items.push(result.value);
    }
    return items;
  } catch {
    return [];
  }
}

export async function writePinnedDeals(env: Env, items: PinnedDeal[]): Promise<void> {
  if (items.length > MAX_PINNED_DEALS) {
    throw new Error(`at most ${MAX_PINNED_DEALS} pinned deals can be stored`);
  }
  await env.TOPICS_KV.put(PINS_KEY, JSON.stringify(items));
}
