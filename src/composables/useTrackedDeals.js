/**
 * Deal follow-up tracker: deals the user signed up for and is waiting on a
 * payout, credit or rebate from.
 *
 * Storage format: JSON array of TrackedDeal objects
 * Key: barfd-tracked-deals-v1
 *
 * Optional sync: with a personal token (localStorage `barfd-sync-token`) the
 * list is merged with `/api/tracker` in KV, so the same list shows up on every
 * device and in the MCP tracker tools. Without a token, or when the server
 * answers 501, the tracker is local-only.
 */

import { computed, ref } from "vue";

import { loadSyncToken, normalizeSyncToken } from "../preferences.js";

export const TRACKED_DEALS_STORAGE_KEY = "barfd-tracked-deals-v1";
/** IDs deleted locally but not yet confirmed deleted on the server. */
export const TRACKED_TOMBSTONES_STORAGE_KEY = "barfd-tracked-deals-deleted-v1";
export const TRACKER_API_PATH = "/api/tracker";

export const TRACKED_DEAL_TYPES = [
  "cashback",
  "signup_bonus",
  "bill_credit",
  "rebate",
  "gift_card_bonus",
  "trial_cancel",
  "price_match",
  "other",
];

export const TRACKED_DEAL_TYPE_LABELS = {
  cashback: "Cashback",
  signup_bonus: "Sign-up bonus",
  bill_credit: "Bill credit",
  rebate: "Rebate",
  gift_card_bonus: "Gift card bonus",
  trial_cancel: "Cancel trial",
  price_match: "Price match",
  other: "Other",
};

export const TRACKED_DEAL_STATUSES = ["in_progress", "waiting_payout", "used", "received", "missed"];

export const TRACKED_DEAL_STATUS_LABELS = {
  in_progress: "In progress",
  waiting_payout: "Waiting payout",
  used: "Used",
  received: "Received",
  missed: "Missed",
};

const OPEN_STATUSES = new Set(["in_progress", "waiting_payout"]);
const DEFAULT_FOLLOW_UP_DAYS = 30;
const MAX_TEXT_LENGTH = 500;
const MAX_NOTES_LENGTH = 5000;

// ── Dates ────────────────────────────────────────────────────────────────

function pad(value) {
  return String(value).padStart(2, "0");
}

/** Local calendar date as YYYY-MM-DD: "due today" means the user's today. */
export function toIsoDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Adds whole days to a YYYY-MM-DD date (calendar arithmetic, DST-safe). */
export function addDaysIso(isoDate, days) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

/** Whole days from `today` until `isoDate`; negative when it is past. */
export function daysUntil(isoDate, now = new Date()) {
  if (!isIsoDate(isoDate)) return null;
  const today = Date.parse(`${toIsoDate(now)}T00:00:00Z`);
  return Math.round((Date.parse(`${isoDate}T00:00:00Z`) - today) / 86_400_000);
}

// ── Validation ───────────────────────────────────────────────────────────

/** Pulls the first dollar amount out of text like "$75 bill credit" or "$1,250.50". */
export function parseExpectedAmount(text) {
  if (typeof text !== "string") return null;
  const match = text.match(/\$\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/)
    ?? text.match(/\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(?:\$|dollars?\b|CAD\b)/i);
  if (!match) return null;
  const amount = Number(`${match[1].replace(/,/g, "")}.${match[2] ?? "0"}`);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

function cleanText(value, max = MAX_TEXT_LENGTH) {
  if (value == null) return "";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanUrl(value) {
  const text = cleanText(value, 2000);
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

function cleanAmount(value) {
  if (value === null || value === undefined || value === "") return undefined;
  const amount = typeof value === "string" ? Number(value.replace(/[$,\s]/g, "")) : value;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return undefined;
  return Math.round(amount * 100) / 100;
}

function isTimestamp(value) {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function generateId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `td-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Validates and normalizes a tracked deal. Returns `{ ok: true, value }` or
 * `{ ok: false, error }`. Fills defaults (dates, status, id, timestamps) so a
 * minimal `{ title }` is a valid new item; existing ids and timestamps are kept.
 */
export function normalizeTrackedDeal(input, now = new Date()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "tracked deal must be an object" };
  }
  const title = cleanText(input.title);
  if (!title) return { ok: false, error: "title is required" };

  const today = toIsoDate(now);
  const signedUpAt = isIsoDate(input.signed_up_at) ? input.signed_up_at : today;
  const status = TRACKED_DEAL_STATUSES.includes(input.status) ? input.status : "waiting_payout";
  const followUpAt = isIsoDate(input.follow_up_at)
    ? input.follow_up_at
    : status === "used"
      ? signedUpAt
      : addDaysIso(signedUpAt, DEFAULT_FOLLOW_UP_DAYS);
  const expectedValue = cleanText(input.expected_value);
  const explicitAmount = cleanAmount(input.expected_amount);
  const spentAmount = cleanAmount(input.spent_amount);
  const timestamp = now.toISOString();
  const createdAt = isTimestamp(input.created_at) ? input.created_at : timestamp;

  const item = {
    id: typeof input.id === "string" && input.id.trim() ? input.id.trim().slice(0, 100) : generateId(),
    title,
    type: TRACKED_DEAL_TYPES.includes(input.type) ? input.type : "other",
    expected_value: expectedValue,
    expected_amount: explicitAmount ?? parseExpectedAmount(expectedValue),
    signed_up_at: signedUpAt,
    follow_up_at: followUpAt,
    status,
    notes: cleanText(input.notes, MAX_NOTES_LENGTH),
    created_at: createdAt,
    updated_at: isTimestamp(input.updated_at) ? input.updated_at : createdAt,
  };

  if (spentAmount !== undefined) item.spent_amount = spentAmount;

  const topicId = input.topic_id == null ? "" : String(input.topic_id).trim();
  if (/^\d+$/.test(topicId)) item.topic_id = topicId;
  const dealer = cleanText(input.dealer);
  if (dealer) item.dealer = dealer;
  const threadUrl = cleanUrl(input.thread_url);
  if (threadUrl) item.thread_url = threadUrl;
  const offerUrl = cleanUrl(input.offer_url);
  if (offerUrl) item.offer_url = offerUrl;
  if (isIsoDate(input.deadline_at)) item.deadline_at = input.deadline_at;

  return { ok: true, value: item };
}

/** Normalizes a list, dropping invalid entries and duplicate ids (first wins). */
export function normalizeTrackedDealList(input, now = new Date()) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const items = [];
  for (const raw of input) {
    const result = normalizeTrackedDeal(raw, now);
    if (!result.ok || seen.has(result.value.id)) continue;
    seen.add(result.value.id);
    items.push(result.value);
  }
  return items;
}

// ── Derived state ────────────────────────────────────────────────────────

/** Open (in progress / waiting payout) and its follow-up or deadline date has arrived. */
export function isTrackedDealDue(item, now = new Date()) {
  if (!item || !OPEN_STATUSES.has(item.status)) return false;
  const today = toIsoDate(now);
  if (isIsoDate(item.follow_up_at) && item.follow_up_at <= today) return true;
  return isIsoDate(item.deadline_at) && item.deadline_at <= today;
}

export function isTrackedDealOpen(item) {
  return Boolean(item) && OPEN_STATUSES.has(item.status);
}

export function summarizeTrackedDeals(items, now = new Date()) {
  let dueCount = 0;
  let activeCount = 0;
  let usedCount = 0;
  let waiting = 0;
  let received = 0;
  let spent = 0;
  for (const item of items) {
    const amount = item.expected_amount ?? 0;
    spent += item.spent_amount ?? 0;
    if (OPEN_STATUSES.has(item.status)) {
      activeCount += 1;
      waiting += amount;
      if (isTrackedDealDue(item, now)) dueCount += 1;
    } else if (item.status === "received" || item.status === "used") {
      usedCount += 1;
      received += amount;
    }
  }
  const savedAmount = Math.round(received * 100) / 100;
  return {
    total: items.length,
    dueCount,
    activeCount,
    usedCount,
    waitingAmount: Math.round(waiting * 100) / 100,
    receivedAmount: savedAmount,
    savedAmount,
    spentAmount: Math.round(spent * 100) / 100,
  };
}

/** Soonest follow-up first; closed items after open ones. */
export function sortTrackedDeals(items) {
  return [...items].sort((a, b) =>
    Number(!isTrackedDealOpen(a)) - Number(!isTrackedDealOpen(b))
    || a.follow_up_at.localeCompare(b.follow_up_at)
    || a.created_at.localeCompare(b.created_at));
}

/**
 * Merges two lists by id; on conflict the later `updated_at` wins (ties keep
 * `local`). Ids in `tombstones` are dropped from both sides.
 */
export function mergeTrackedDealLists(local, remote, tombstones = new Set()) {
  const merged = new Map();
  for (const item of remote) if (!tombstones.has(item.id)) merged.set(item.id, item);
  for (const item of local) {
    if (tombstones.has(item.id)) continue;
    const existing = merged.get(item.id);
    if (!existing || Date.parse(item.updated_at) >= Date.parse(existing.updated_at)) {
      merged.set(item.id, item);
    }
  }
  return [...merged.values()];
}

function sameList(a, b) {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((item) => [item.id, item]));
  return b.every((item) => {
    const other = byId.get(item.id);
    return other && JSON.stringify(other) === JSON.stringify(item);
  });
}

// ── Calendar reminder ────────────────────────────────────────────────────

function escapeIcsText(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Folds a content line to 75 octets (RFC 5545 §3.1) without splitting UTF-8 sequences. */
function foldIcsLine(line) {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const charSize = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (size + charSize > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += charSize;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function icsTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * An all-day VEVENT on `follow_up_at` with a morning alarm, as a complete
 * VCALENDAR document (CRLF line endings, folded lines, escaped text).
 */
export function buildTrackedDealIcs(item, now = new Date()) {
  const start = isIsoDate(item.follow_up_at) ? item.follow_up_at : addDaysIso(toIsoDate(now), DEFAULT_FOLLOW_UP_DAYS);
  const description = [
    item.expected_value && `Expected: ${item.expected_value}`,
    item.dealer && `Dealer: ${item.dealer}`,
    item.type && `Type: ${TRACKED_DEAL_TYPE_LABELS[item.type] ?? item.type}`,
    item.signed_up_at && `Signed up: ${item.signed_up_at}`,
    item.deadline_at && `Deadline: ${item.deadline_at}`,
    item.thread_url && `Thread: ${item.thread_url}`,
    item.offer_url && `Offer: ${item.offer_url}`,
    item.notes && `Notes: ${item.notes}`,
  ].filter(Boolean).join("\n");
  const summary = `Follow up: ${item.title}${item.expected_value ? ` (${item.expected_value})` : ""}`;

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//barfd//Deal Tracker//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${escapeIcsText(item.id)}@barfd`,
    `DTSTAMP:${icsTimestamp(now)}`,
    `DTSTART;VALUE=DATE:${start.replace(/-/g, "")}`,
    `DTEND;VALUE=DATE:${addDaysIso(start, 1).replace(/-/g, "")}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    description && `DESCRIPTION:${escapeIcsText(description)}`,
    (item.thread_url || item.offer_url) && `URL:${item.thread_url || item.offer_url}`,
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeIcsText(summary)}`,
    "TRIGGER:PT9H",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean);
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

export function trackedDealIcsFilename(item) {
  const slug = String(item.title || "deal")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "deal";
  return `follow-up-${slug}.ics`;
}

export function downloadTrackedDealIcs(item) {
  const blob = new Blob([buildTrackedDealIcs(item)], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = trackedDealIcsFilename(item);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ── Storage ──────────────────────────────────────────────────────────────

function loadItems() {
  try {
    const raw = localStorage.getItem(TRACKED_DEALS_STORAGE_KEY);
    return raw ? normalizeTrackedDealList(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function loadTombstones() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TRACKED_TOMBSTONES_STORAGE_KEY) || "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function persistTombstones() {
  try {
    if (tombstones.size) {
      localStorage.setItem(TRACKED_TOMBSTONES_STORAGE_KEY, JSON.stringify([...tombstones]));
    } else {
      localStorage.removeItem(TRACKED_TOMBSTONES_STORAGE_KEY);
    }
  } catch {
    // quota exceeded or private-browsing restriction — fail silently
  }
}

function persist() {
  try {
    localStorage.setItem(TRACKED_DEALS_STORAGE_KEY, JSON.stringify(trackedDeals.value));
  } catch {
    // quota exceeded or private-browsing restriction — fail silently
  }
}

// ── Reactive state ───────────────────────────────────────────────────────

export const trackedDeals = ref(loadItems());
let tombstones = loadTombstones();

/** "local" | "synced" | "syncing" | "error" */
export const syncStatus = ref("local");
export const syncError = ref("");
export const lastSyncedAt = ref(null);

export const trackedSummary = computed(() => summarizeTrackedDeals(trackedDeals.value));

function commit(items) {
  trackedDeals.value = items;
  persist();
  scheduleSync();
}

/**
 * Adds a deal. Returns the stored item, or `null` with `error` set when the
 * input is invalid (`{ item, error }` shape kept simple for callers: check `item`).
 */
export function addTrackedDeal(input, now = new Date()) {
  const result = normalizeTrackedDeal({ ...input, id: undefined, created_at: undefined, updated_at: undefined }, now);
  if (!result.ok) return { item: null, error: result.error };
  commit([...trackedDeals.value, result.value]);
  return { item: result.value, error: "" };
}

export function updateTrackedDeal(id, patch, now = new Date()) {
  const existing = trackedDeals.value.find((item) => item.id === id);
  if (!existing) return { item: null, error: "tracked deal not found" };
  const next = { ...existing, ...patch, id, created_at: existing.created_at, updated_at: now.toISOString() };
  // Editing the reward text without an explicit amount re-parses the amount.
  if (patch && "expected_value" in patch && !("expected_amount" in patch)) next.expected_amount = null;
  for (const key of ["topic_id", "dealer", "thread_url", "offer_url", "deadline_at", "spent_amount"]) {
    if (next[key] === "" || next[key] === null) delete next[key];
  }
  const result = normalizeTrackedDeal(next, now);
  if (!result.ok) return { item: null, error: result.error };
  commit(trackedDeals.value.map((item) => (item.id === id ? result.value : item)));
  return { item: result.value, error: "" };
}

export function deleteTrackedDeal(id) {
  if (!trackedDeals.value.some((item) => item.id === id)) return false;
  tombstones.add(id);
  persistTombstones();
  commit(trackedDeals.value.filter((item) => item.id !== id));
  return true;
}

/** Pushes the follow-up `days` past today, or past the current date when that is still ahead. */
export function snoozeTrackedDeal(id, days = 14, now = new Date()) {
  const existing = trackedDeals.value.find((item) => item.id === id);
  if (!existing) return { item: null, error: "tracked deal not found" };
  const today = toIsoDate(now);
  const base = existing.follow_up_at > today ? existing.follow_up_at : today;
  return updateTrackedDeal(id, { follow_up_at: addDaysIso(base, days) }, now);
}

export function markTrackedReceived(id, now = new Date()) {
  return updateTrackedDeal(id, { status: "received" }, now);
}

export function getTrackedByTopicId(topicId) {
  if (topicId == null) return null;
  const key = String(topicId);
  return trackedDeals.value.find((item) => item.topic_id === key) ?? null;
}

export function isDealTracked(topicId) {
  return getTrackedByTopicId(topicId) !== null;
}

/** Replaces the whole list (settings restore). Local-only: does not tombstone the old items. */
export function replaceTrackedDeals(items) {
  tombstones = new Set();
  persistTombstones();
  commit(normalizeTrackedDealList(items));
}

/** Re-reads the list from localStorage, e.g. after a settings import wrote it. */
export function reloadTrackedDeals() {
  trackedDeals.value = loadItems();
  tombstones = loadTombstones();
}

// ── Sync ─────────────────────────────────────────────────────────────────

let syncInFlight = null;
let syncQueued = false;

function scheduleSync() {
  const token = loadSyncToken();
  if (!token || typeof fetch !== "function") return;
  if (syncInFlight) {
    syncQueued = true;
    return;
  }
  syncTrackedDeals(token).catch(() => {});
}

function authHeaders(token) {
  return { Authorization: `Bearer ${token}`, Accept: "application/json" };
}

function readItems(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.items)) return body.items;
  return null;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Uses the server's `error` text (e.g. a 400 naming the bad item) when it sends one. */
async function describeFailure(response) {
  const body = await readJson(response);
  const detail = body && typeof body.error === "string" ? `: ${body.error}` : "";
  return `Sync failed (HTTP ${response.status})${detail}.`;
}

async function runSync(rawToken) {
  const token = normalizeSyncToken(rawToken);
  if (!token) {
    syncStatus.value = "local";
    syncError.value = "";
    return { ok: true, mode: "local" };
  }
  syncStatus.value = "syncing";
  syncError.value = "";

  const fail = (message, mode = "error") => {
    syncStatus.value = mode === "local" ? "local" : "error";
    syncError.value = mode === "local" ? "" : message;
    return { ok: mode === "local", mode, error: message };
  };

  try {
    const getResponse = await fetch(TRACKER_API_PATH, { headers: authHeaders(token), cache: "no-store" });
    if (getResponse.status === 501) return fail("Server sync is not enabled; tracking locally.", "local");
    if (getResponse.status === 401 || getResponse.status === 403) return fail("Sync token was rejected.");
    if (!getResponse.ok) return fail(await describeFailure(getResponse));

    const remoteItems = readItems(await getResponse.json());
    if (!remoteItems) return fail("Sync failed: unexpected response from server.");
    const remote = normalizeTrackedDealList(remoteItems);
    const local = trackedDeals.value;
    let merged = mergeTrackedDealLists(local, remote, tombstones);
    const pushedTombstones = [...tombstones];

    if (!sameList(merged, remote) || pushedTombstones.length) {
      const putResponse = await fetch(TRACKER_API_PATH, {
        method: "PUT",
        headers: { ...authHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({ items: merged, replace: true }),
      });
      if (putResponse.status === 501) return fail("Server sync is not enabled; tracking locally.", "local");
      if (putResponse.status === 401 || putResponse.status === 403) return fail("Sync token was rejected.");
      if (!putResponse.ok) return fail(await describeFailure(putResponse));
      for (const id of pushedTombstones) tombstones.delete(id);
      persistTombstones();
      // The server answers with what it stored (trimmed, rounded, empty fields dropped); adopt it.
      const stored = readItems(await readJson(putResponse));
      if (stored) merged = normalizeTrackedDealList(stored);
    }

    // Keep edits made locally while the request was in flight; they sync on the queued pass.
    const latest = trackedDeals.value === local ? merged : mergeTrackedDealLists(trackedDeals.value, merged, tombstones);
    if (!sameList(latest, trackedDeals.value)) {
      trackedDeals.value = latest;
      persist();
    }
    syncStatus.value = "synced";
    lastSyncedAt.value = new Date().toISOString();
    return { ok: true, mode: "synced" };
  } catch (error) {
    return fail(`Sync failed: ${error?.message || "network error"}.`);
  }
}

/**
 * Merges the local list with `/api/tracker`: GET, merge by id (newer
 * `updated_at` wins, local deletions win), then PUT the result if it differs
 * from the server's copy. 501 means server sync is off (local-only mode); 401
 * sets `syncError`. Concurrent calls share one request.
 */
export async function syncTrackedDeals(token = loadSyncToken()) {
  if (syncInFlight) {
    syncQueued = true;
    return syncInFlight;
  }
  syncInFlight = runSync(token);
  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
    if (syncQueued) {
      syncQueued = false;
      syncTrackedDeals(loadSyncToken()).catch(() => {});
    }
  }
}

export default function useTrackedDeals() {
  return {
    trackedDeals,
    trackedSummary,
    syncStatus,
    syncError,
    lastSyncedAt,
    addTrackedDeal,
    updateTrackedDeal,
    deleteTrackedDeal,
    snoozeTrackedDeal,
    markTrackedReceived,
    isDealTracked,
    getTrackedByTopicId,
    isTrackedDealDue,
    replaceTrackedDeals,
    reloadTrackedDeals,
    syncTrackedDeals,
    buildTrackedDealIcs,
    downloadTrackedDealIcs,
  };
}
