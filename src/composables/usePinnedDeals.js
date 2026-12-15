/**
 * Pinned deals: lightweight one-click bookmarks that float to the top of the
 * feed, survive "Hide seen", and preserve a snapshot when a deal ages off
 * `/topics.json`.
 *
 * Storage format: JSON array of PinnedDeal objects
 * Key: barfd-pinned-deals-v1
 *
 * Optional sync: with a personal token (localStorage `barfd-sync-token`) the
 * list is merged with `/api/pins` in KV, so pins follow you across devices and
 * show up in the MCP pin tools. Without a token, or when the server answers
 * 501, pins stay local-only.
 */

import { computed, ref } from "vue";

import { loadSyncToken, normalizeSyncToken } from "../preferences.js";

export const PINNED_DEALS_STORAGE_KEY = "barfd-pinned-deals-v1";
/** Topic IDs unpinned locally but not yet confirmed removed on the server. */
export const PINNED_TOMBSTONES_STORAGE_KEY = "barfd-pinned-deals-deleted-v1";
export const PINS_API_PATH = "/api/pins";

const MAX_TEXT_LENGTH = 500;

// ── Validation ───────────────────────────────────────────────────────────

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

function cleanScore(value) {
  if (value === null || value === undefined || value === "") return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : undefined;
}

function isTimestamp(value) {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

/**
 * Validates and normalizes a pinned deal snapshot. Returns `{ ok: true, value }`
 * or `{ ok: false, error }`.
 */
export function normalizePinnedDeal(input, now = new Date()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "pinned deal must be an object" };
  }
  const topicId = input.topic_id == null ? "" : String(input.topic_id).trim();
  if (!/^\d+$/.test(topicId)) return { ok: false, error: "topic_id must be a numeric RFD topic ID" };

  const title = cleanText(input.title);
  if (!title) return { ok: false, error: "title is required" };

  const timestamp = now.toISOString();
  const pinnedAt = isTimestamp(input.pinned_at) ? input.pinned_at : timestamp;

  const item = {
    topic_id: topicId,
    title,
    pinned_at: pinnedAt,
    updated_at: isTimestamp(input.updated_at) ? input.updated_at : pinnedAt,
  };

  const dealer = cleanText(input.dealer);
  if (dealer) item.dealer = dealer;
  const threadUrl = cleanUrl(input.thread_url);
  if (threadUrl) item.thread_url = threadUrl;
  const offerUrl = cleanUrl(input.offer_url);
  if (offerUrl) item.offer_url = offerUrl;
  const score = cleanScore(input.score);
  if (score !== undefined) item.score = score;

  return { ok: true, value: item };
}

/** Normalizes a list, dropping invalid entries and duplicate topic_ids (first wins). */
export function normalizePinnedDealList(input, now = new Date()) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const items = [];
  for (const raw of input) {
    const result = normalizePinnedDeal(raw, now);
    if (!result.ok || seen.has(result.value.topic_id)) continue;
    seen.add(result.value.topic_id);
    items.push(result.value);
  }
  return items;
}

/** Most recently pinned first, with topic_id as a deterministic tie-breaker. */
export function sortPinnedDeals(items) {
  return [...items].sort((a, b) =>
    b.pinned_at.localeCompare(a.pinned_at) || a.topic_id.localeCompare(b.topic_id));
}

/**
 * Merges two lists by `topic_id`; on conflict the later `updated_at` wins (ties
 * keep `local`). Topic IDs in `tombstones` are dropped from both sides.
 */
export function mergePinnedDealLists(local, remote, tombstones = new Set()) {
  const merged = new Map();
  for (const item of remote) if (!tombstones.has(item.topic_id)) merged.set(item.topic_id, item);
  for (const item of local) {
    if (tombstones.has(item.topic_id)) continue;
    const existing = merged.get(item.topic_id);
    if (!existing || Date.parse(item.updated_at) >= Date.parse(existing.updated_at)) {
      merged.set(item.topic_id, item);
    }
  }
  return [...merged.values()];
}

function sameList(a, b) {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((item) => [item.topic_id, item]));
  return b.every((item) => {
    const other = byId.get(item.topic_id);
    return other && JSON.stringify(other) === JSON.stringify(item);
  });
}

// ── Storage ──────────────────────────────────────────────────────────────

function loadItems() {
  try {
    const raw = localStorage.getItem(PINNED_DEALS_STORAGE_KEY);
    return raw ? normalizePinnedDealList(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function loadTombstones() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PINNED_TOMBSTONES_STORAGE_KEY) || "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function persistTombstones() {
  try {
    if (tombstones.size) {
      localStorage.setItem(PINNED_TOMBSTONES_STORAGE_KEY, JSON.stringify([...tombstones]));
    } else {
      localStorage.removeItem(PINNED_TOMBSTONES_STORAGE_KEY);
    }
  } catch {
    // quota exceeded or private-browsing restriction — fail silently
  }
}

function persist() {
  try {
    if (pinnedDeals.value.length) {
      localStorage.setItem(PINNED_DEALS_STORAGE_KEY, JSON.stringify(pinnedDeals.value));
    } else {
      localStorage.removeItem(PINNED_DEALS_STORAGE_KEY);
    }
  } catch {
    // quota exceeded or private-browsing restriction — fail silently
  }
}

// ── Reactive state ───────────────────────────────────────────────────────

export const pinnedDeals = ref(loadItems());
let tombstones = loadTombstones();

export const pinnedIds = computed(() => new Set(pinnedDeals.value.map((item) => item.topic_id)));
export const pinnedById = computed(() => new Map(pinnedDeals.value.map((item) => [item.topic_id, item])));
export const pinnedCount = computed(() => pinnedDeals.value.length);

/** "local" | "synced" | "syncing" | "error" */
export const pinSyncStatus = ref("local");
export const pinSyncError = ref("");
export const lastPinSyncedAt = ref(null);

function commit(items) {
  pinnedDeals.value = items;
  persist();
  scheduleSync();
}

/**
 * Pins a deal snapshot (or updates an existing pin's snapshot in place).
 * Clears any pending tombstone for that topic so re-pinning survives sync.
 */
export function pinDeal(input, now = new Date()) {
  const existingKey = input && typeof input === "object" && input.topic_id != null ? String(input.topic_id).trim() : "";
  const existing = existingKey ? pinnedById.value.get(existingKey) : null;
  const result = normalizePinnedDeal(
    {
      ...input,
      pinned_at: existing ? existing.pinned_at : undefined,
      updated_at: now.toISOString(),
    },
    now,
  );
  if (!result.ok) return { item: null, error: result.error };

  if (tombstones.delete(result.value.topic_id)) persistTombstones();
  const next = existing
    ? pinnedDeals.value.map((item) => (item.topic_id === result.value.topic_id ? result.value : item))
    : [...pinnedDeals.value, result.value];
  commit(next);
  return { item: result.value, error: "" };
}

export function unpinDeal(topicId) {
  if (topicId == null) return false;
  const key = String(topicId).trim();
  if (!pinnedIds.value.has(key)) return false;
  tombstones.add(key);
  persistTombstones();
  commit(pinnedDeals.value.filter((item) => item.topic_id !== key));
  return true;
}

export function isPinned(topicId) {
  if (topicId == null) return false;
  return pinnedIds.value.has(String(topicId));
}

export function getPinnedDeal(topicId) {
  if (topicId == null) return null;
  return pinnedById.value.get(String(topicId)) ?? null;
}

export function clearPinned() {
  if (!pinnedDeals.value.length) return false;
  for (const item of pinnedDeals.value) tombstones.add(item.topic_id);
  persistTombstones();
  commit([]);
  return true;
}

/** Replaces the whole pin list (settings restore). Local-only: clears tombstones. */
export function replacePinnedDeals(items) {
  tombstones = new Set();
  persistTombstones();
  commit(normalizePinnedDealList(items));
}

/** Re-reads pins from localStorage, e.g. after a settings import wrote them. */
export function reloadPinnedDeals() {
  pinnedDeals.value = loadItems();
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
  syncPinnedDeals(token).catch(() => {});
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

async function describeFailure(response) {
  const body = await readJson(response);
  const detail = body && typeof body.error === "string" ? `: ${body.error}` : "";
  return `Pin sync failed (HTTP ${response.status})${detail}.`;
}

async function runSync(rawToken) {
  const token = normalizeSyncToken(rawToken);
  if (!token) {
    pinSyncStatus.value = "local";
    pinSyncError.value = "";
    return { ok: true, mode: "local" };
  }
  pinSyncStatus.value = "syncing";
  pinSyncError.value = "";

  const fail = (message, mode = "error") => {
    pinSyncStatus.value = mode === "local" ? "local" : "error";
    pinSyncError.value = mode === "local" ? "" : message;
    return { ok: mode === "local", mode, error: message };
  };

  try {
    const getResponse = await fetch(PINS_API_PATH, { headers: authHeaders(token), cache: "no-store" });
    if (getResponse.status === 501) return fail("Server sync is not enabled; pinning locally.", "local");
    if (getResponse.status === 401 || getResponse.status === 403) return fail("Sync token was rejected.");
    if (!getResponse.ok) return fail(await describeFailure(getResponse));

    const remoteItems = readItems(await getResponse.json());
    if (!remoteItems) return fail("Pin sync failed: unexpected response from server.");
    const remote = normalizePinnedDealList(remoteItems);
    const local = pinnedDeals.value;
    let merged = mergePinnedDealLists(local, remote, tombstones);
    const pushedTombstones = [...tombstones];

    if (!sameList(merged, remote) || pushedTombstones.length) {
      const putResponse = await fetch(PINS_API_PATH, {
        method: "PUT",
        headers: { ...authHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({ items: merged, replace: true }),
      });
      if (putResponse.status === 501) return fail("Server sync is not enabled; pinning locally.", "local");
      if (putResponse.status === 401 || putResponse.status === 403) return fail("Sync token was rejected.");
      if (!putResponse.ok) return fail(await describeFailure(putResponse));
      for (const id of pushedTombstones) tombstones.delete(id);
      persistTombstones();
      const stored = readItems(await readJson(putResponse));
      if (stored) merged = normalizePinnedDealList(stored);
    }

    const latest = pinnedDeals.value === local ? merged : mergePinnedDealLists(pinnedDeals.value, merged, tombstones);
    if (!sameList(latest, pinnedDeals.value)) {
      pinnedDeals.value = latest;
      persist();
    }
    pinSyncStatus.value = "synced";
    lastPinSyncedAt.value = new Date().toISOString();
    return { ok: true, mode: "synced" };
  } catch (error) {
    return fail(`Pin sync failed: ${error?.message || "network error"}.`);
  }
}

/**
 * Merges the local pin list with `/api/pins`: GET, merge by topic_id (newer
 * `updated_at` wins, local unpins win), then PUT when it differs from the
 * server's copy. Concurrent calls share one request.
 */
export async function syncPinnedDeals(token = loadSyncToken()) {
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
      syncPinnedDeals(loadSyncToken()).catch(() => {});
    }
  }
}

export default function usePinnedDeals() {
  return {
    pinnedDeals,
    pinnedIds,
    pinnedById,
    pinnedCount,
    pinSyncStatus,
    pinSyncError,
    lastPinSyncedAt,
    pinDeal,
    unpinDeal,
    isPinned,
    getPinnedDeal,
    clearPinned,
    replacePinnedDeals,
    reloadPinnedDeals,
    syncPinnedDeals,
  };
}
