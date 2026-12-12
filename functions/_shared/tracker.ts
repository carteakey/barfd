import type { Env } from "./topics";

/**
 * Deal follow-up tracker shared by `/api/tracker` (browser sync) and the MCP
 * tracker tools. Both read and write the same KV key, so an item created from
 * an MCP client shows up in the browser after its next sync and vice versa.
 */
export const TRACKER_KEY = "barfd:tracker:v1";

/** Hard cap on stored items: the whole list is one KV value rewritten on every change. */
export const MAX_TRACKED_DEALS = 500;

const MAX_TEXT_LENGTH = 500;
const MAX_NOTES_LENGTH = 5000;

export const TRACKED_DEAL_TYPES = [
  "cashback",
  "signup_bonus",
  "bill_credit",
  "rebate",
  "gift_card_bonus",
  "trial_cancel",
  "price_match",
  "other",
] as const;

export const TRACKED_DEAL_STATUSES = [
  "in_progress",
  "waiting_payout",
  "used",
  "received",
  "missed",
] as const;

export type TrackedDealType = (typeof TRACKED_DEAL_TYPES)[number];
export type TrackedDealStatus = (typeof TRACKED_DEAL_STATUSES)[number];

export interface TrackedDeal {
  id: string;
  topic_id?: string;
  title: string;
  dealer?: string;
  thread_url?: string;
  offer_url?: string;
  type: TrackedDealType;
  expected_value: string;
  expected_amount: number | null;
  spent_amount?: number;
  signed_up_at: string; // YYYY-MM-DD
  follow_up_at: string; // YYYY-MM-DD
  deadline_at?: string; // YYYY-MM-DD
  status: TrackedDealStatus;
  notes: string;
  created_at: string;
  updated_at: string;
}

/** Statuses that still need the user to do or check something. */
const OPEN_STATUSES: ReadonlySet<TrackedDealStatus> = new Set(["in_progress", "waiting_payout"]);

export type ValidationOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

type Fields = Record<string, unknown>;

export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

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

/** Per-field validators. Each returns the normalized value, `undefined` to clear an optional field, or an error string. */
const FIELD_RULES: Record<string, (value: unknown) => { value: unknown } | { error: string }> = {
  topic_id: (value) => {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return { value: String(value) };
    if (typeof value === "string" && /^\d+$/.test(value.trim())) return { value: value.trim() };
    if (value === "" || value === null) return { value: undefined };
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
  type: (value) => TRACKED_DEAL_TYPES.includes(value as TrackedDealType)
    ? { value }
    : { error: `type must be one of: ${TRACKED_DEAL_TYPES.join(", ")}` },
  expected_value: (value) => {
    if (value === null) return { value: "" };
    if (typeof value === "number" && Number.isFinite(value)) return { value: String(value) };
    if (typeof value !== "string") return { error: "expected_value must be a string" };
    if (value.length > MAX_TEXT_LENGTH) return { error: `expected_value must be at most ${MAX_TEXT_LENGTH} characters` };
    return { value: value.trim() };
  },
  expected_amount: (value) => {
    if (value === null || value === "") return { value: null };
    const amount = typeof value === "string" ? Number(value.replace(/[$,\s]/g, "")) : value;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
      return { error: "expected_amount must be a non-negative number or null" };
    }
    return { value: Math.round(amount * 100) / 100 };
  },
  spent_amount: (value) => {
    if (value === null || value === "") return { value: undefined };
    const amount = typeof value === "string" ? Number(value.replace(/[$,\s]/g, "")) : value;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
      return { error: "spent_amount must be a non-negative number or null" };
    }
    return { value: Math.round(amount * 100) / 100 };
  },
  signed_up_at: requiredDate("signed_up_at"),
  follow_up_at: (value) => {
    if (value === null || value === "") return { value: undefined };
    return isIsoDate(value) ? { value } : { error: "follow_up_at must be a YYYY-MM-DD date" };
  },
  deadline_at: (value) => {
    if (value === null || value === "") return { value: undefined };
    return isIsoDate(value) ? { value } : { error: "deadline_at must be a YYYY-MM-DD date" };
  },
  status: (value) => TRACKED_DEAL_STATUSES.includes(value as TrackedDealStatus)
    ? { value }
    : { error: `status must be one of: ${TRACKED_DEAL_STATUSES.join(", ")}` },
  notes: (value) => {
    if (value === null) return { value: "" };
    if (typeof value !== "string") return { error: "notes must be a string" };
    if (value.length > MAX_NOTES_LENGTH) return { error: `notes must be at most ${MAX_NOTES_LENGTH} characters` };
    return { value };
  },
};

/** Fields a client may set on create or update; `id` and the timestamps are server-owned. */
export const EDITABLE_FIELDS = Object.keys(FIELD_RULES);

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

function requiredDate(name: string) {
  return (value: unknown) => isIsoDate(value) ? { value } : { error: `${name} must be a YYYY-MM-DD date` };
}

/** Validates the client-settable fields present in `input`, ignoring unknown keys. */
function validateFields(input: Fields): ValidationOutcome<Fields> {
  const fields: Fields = {};
  for (const key of EDITABLE_FIELDS) {
    if (!(key in input) || input[key] === undefined) continue;
    const result = FIELD_RULES[key](input[key]);
    if ("error" in result) return { ok: false, error: result.error };
    fields[key] = result.value;
  }
  return { ok: true, value: fields };
}

/** Drops keys whose value is `undefined` so stored JSON has no explicit gaps. */
function compact(item: TrackedDeal): TrackedDeal {
  return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as unknown as TrackedDeal;
}

function newId(): string {
  return crypto.randomUUID();
}

/** Builds a new tracked deal from client input, applying defaults. */
export function createTrackedDeal(input: unknown, now = new Date()): ValidationOutcome<TrackedDeal> {
  if (!isPlainObject(input)) return { ok: false, error: "tracked deal must be an object" };
  const validated = validateFields(input);
  if (!validated.ok) return validated;
  const fields = validated.value;

  if (fields.title === undefined) return { ok: false, error: "title is required" };
  const signedUpAt = (fields.signed_up_at as string | undefined) ?? todayIso(now);
  const status = (fields.status as TrackedDealStatus | undefined) ?? "in_progress";
  // Instant "used" deals do not need a future reminder date; default to the day used.
  if (fields.follow_up_at === undefined) {
    if (status === "used") fields.follow_up_at = signedUpAt;
    else return { ok: false, error: "follow_up_at must be a YYYY-MM-DD date" };
  }

  const timestamp = now.toISOString();
  return {
    ok: true,
    value: compact({
      id: newId(),
      type: "other",
      expected_value: "",
      expected_amount: null,
      signed_up_at: signedUpAt,
      status,
      notes: "",
      ...fields,
      created_at: timestamp,
      updated_at: timestamp,
    } as TrackedDeal),
  };
}

/** Applies a partial update. Passing `null` or `""` clears an optional field. */
export function updateTrackedDeal(item: TrackedDeal, patch: unknown, now = new Date()): ValidationOutcome<TrackedDeal> {
  if (!isPlainObject(patch)) return { ok: false, error: "update must be an object" };
  const validated = validateFields(patch);
  if (!validated.ok) return validated;

  const updated: TrackedDeal = { ...item, ...validated.value, updated_at: now.toISOString() } as TrackedDeal;
  if (updated.follow_up_at === undefined) {
    if (updated.status === "used") updated.follow_up_at = updated.signed_up_at;
    else return { ok: false, error: "follow_up_at must be a YYYY-MM-DD date" };
  }
  if (typeof patch.append_note === "string" && patch.append_note.trim()) {
    const line = `[${todayIso(now)}] ${patch.append_note.trim()}`;
    updated.notes = updated.notes ? `${updated.notes}\n${line}` : line;
    if (updated.notes.length > MAX_NOTES_LENGTH) {
      return { ok: false, error: `notes must be at most ${MAX_NOTES_LENGTH} characters` };
    }
  }
  return { ok: true, value: compact(updated) };
}

/**
 * Validates a complete stored item, such as one uploaded by the browser on sync.
 * The client owns `id` and the timestamps here, since they came from a previous
 * create; missing timestamps are filled rather than rejected.
 */
export function normalizeTrackedDeal(input: unknown, now = new Date()): ValidationOutcome<TrackedDeal> {
  if (!isPlainObject(input)) return { ok: false, error: "tracked deal must be an object" };
  if (typeof input.id !== "string" || !input.id.trim() || input.id.length > 100) {
    return { ok: false, error: "id must be a non-empty string" };
  }
  const created = createTrackedDeal(input, now);
  if (!created.ok) return created;

  const timestamp = now.toISOString();
  const createdAt = isTimestamp(input.created_at) ? input.created_at : timestamp;
  const updatedAt = isTimestamp(input.updated_at) ? input.updated_at : createdAt;
  return { ok: true, value: { ...created.value, id: input.id.trim(), created_at: createdAt, updated_at: updatedAt } };
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

/** Validates an uploaded list, reporting the first bad item by index. */
export function normalizeTrackedDeals(input: unknown, now = new Date()): ValidationOutcome<TrackedDeal[]> {
  if (!Array.isArray(input)) return { ok: false, error: "items must be an array" };
  if (input.length > MAX_TRACKED_DEALS) {
    return { ok: false, error: `at most ${MAX_TRACKED_DEALS} tracked deals can be stored` };
  }
  const items: TrackedDeal[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of input.entries()) {
    const result = normalizeTrackedDeal(raw, now);
    if (!result.ok) return { ok: false, error: `items[${index}]: ${result.error}` };
    if (seen.has(result.value.id)) return { ok: false, error: `items[${index}]: duplicate id ${result.value.id}` };
    seen.add(result.value.id);
    items.push(result.value);
  }
  return { ok: true, value: items };
}

/**
 * Merges an uploaded list into the stored one by `id`; on a conflict the item
 * with the later `updated_at` wins, so an edit made through MCP is not lost to
 * a stale browser copy. Items only on the server are kept: removing one takes
 * `DELETE` or a `replace` upload.
 */
export function mergeTrackedDeals(stored: TrackedDeal[], incoming: TrackedDeal[]): TrackedDeal[] {
  const merged = new Map(stored.map((item) => [item.id, item]));
  for (const item of incoming) {
    const existing = merged.get(item.id);
    if (!existing || Date.parse(item.updated_at) >= Date.parse(existing.updated_at)) {
      merged.set(item.id, item);
    }
  }
  return [...merged.values()];
}

/** Due means an open item whose follow-up date has arrived. */
export function isTrackedDealDue(item: TrackedDeal, today = todayIso()): boolean {
  return OPEN_STATUSES.has(item.status) && item.follow_up_at <= today;
}

export interface TrackedDealSummary {
  total: number;
  due: number;
  used: number;
  pending_amount: number;
  collected_amount: number;
  spent_amount: number;
}

export function summarizeTrackedDeals(items: TrackedDeal[], today = todayIso()): TrackedDealSummary {
  let due = 0;
  let used = 0;
  let pending = 0;
  let collected = 0;
  let spent = 0;
  for (const item of items) {
    if (isTrackedDealDue(item, today)) due += 1;
    const amount = item.expected_amount ?? 0;
    spent += item.spent_amount ?? 0;
    if (OPEN_STATUSES.has(item.status)) {
      pending += amount;
    } else if (item.status === "received" || item.status === "used") {
      used += 1;
      collected += amount;
    }
  }
  return {
    total: items.length,
    due,
    used,
    pending_amount: Math.round(pending * 100) / 100,
    collected_amount: Math.round(collected * 100) / 100,
    spent_amount: Math.round(spent * 100) / 100,
  };
}

/** Oldest follow-up first, so whatever needs attention soonest leads. */
export function sortTrackedDeals(items: TrackedDeal[]): TrackedDeal[] {
  return [...items].sort((a, b) =>
    a.follow_up_at.localeCompare(b.follow_up_at) || a.created_at.localeCompare(b.created_at));
}

/** Reads stored items, dropping anything unreadable rather than failing the request. */
export async function readTrackedDeals(env: Env): Promise<TrackedDeal[]> {
  const raw = await env.TOPICS_KV.get(TRACKER_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      const result = normalizeTrackedDeal(entry);
      return result.ok ? [result.value] : [];
    });
  } catch {
    return [];
  }
}

export async function writeTrackedDeals(env: Env, items: TrackedDeal[]): Promise<void> {
  if (items.length > MAX_TRACKED_DEALS) {
    throw new Error(`at most ${MAX_TRACKED_DEALS} tracked deals can be stored`);
  }
  await env.TOPICS_KV.put(TRACKER_KEY, JSON.stringify(items));
}
