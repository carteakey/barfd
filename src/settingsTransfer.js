import { normalizePinnedDealList, PINNED_DEALS_STORAGE_KEY } from "./composables/usePinnedDeals.js";
import { normalizeTrackedDealList, TRACKED_DEALS_STORAGE_KEY } from "./composables/useTrackedDeals.js";
import { UI_PREFS_STORAGE_KEY } from "./preferences.js";

/**
 * Keys owned by the app that contain user settings, exported as raw strings.
 * Tracked and pinned deals are exported separately as `trackedDeals` and
 * `pinnedDeals`, and the personal sync token (`barfd-sync-token`) is
 * deliberately absent: a backup file is something people share, and the token
 * grants write access to their KV data.
 */
export const SETTINGS_STORAGE_KEYS = [
  "sortMethod",
  "theme",
  UI_PREFS_STORAGE_KEY,
  "rfd-seen-deals",
];

/** Version 2 added `trackedDeals`, version 3 added `pinnedDeals`; older files still import. */
export const EXPORT_VERSION = 3;
const SUPPORTED_VERSIONS = new Set([1, 2, 3]);

/** Drops any token-like field from the UI blob before it leaves the browser. */
function stripSecrets(key, value) {
  if (key !== UI_PREFS_STORAGE_KEY) return value;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return value;
    delete parsed.syncToken;
    return JSON.stringify(parsed);
  } catch {
    return value;
  }
}

function readTrackedDeals(storage) {
  try {
    const raw = storage.getItem(TRACKED_DEALS_STORAGE_KEY);
    return raw ? normalizeTrackedDealList(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function readPinnedDeals(storage) {
  try {
    const raw = storage.getItem(PINNED_DEALS_STORAGE_KEY);
    return raw ? normalizePinnedDealList(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/**
 * Serializes every app localStorage setting, plus tracked and pinned deals,
 * into a portable JSON document. Never includes the sync token.
 */
export function exportLocalStorageSettings(storage = localStorage) {
  const settings = {};
  for (const key of SETTINGS_STORAGE_KEYS) {
    const value = storage.getItem(key);
    if (value != null) settings[key] = stripSecrets(key, value);
  }
  return JSON.stringify(
    {
      version: EXPORT_VERSION,
      settings,
      trackedDeals: readTrackedDeals(storage),
      pinnedDeals: readPinnedDeals(storage),
    },
    null,
    2,
  );
}

/**
 * Restores an export produced by exportLocalStorageSettings.
 * Missing setting keys are removed, so importing is an exact replacement of
 * app settings. A version 2 file also replaces the tracked deal list; a
 * version 1 file predates the tracker and leaves it untouched. The sync token
 * is never read from or written by an import.
 *
 * Returns true on success, false (with storage unchanged) on an invalid file.
 * After a successful import, call `reloadTrackedDeals()` to refresh the
 * in-memory tracker list.
 */
export function importLocalStorageSettings(contents, storage = localStorage) {
  let parsed;
  try {
    parsed = typeof contents === "string" ? JSON.parse(contents) : contents;
  } catch {
    return false;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !SUPPORTED_VERSIONS.has(parsed.version) ||
    !parsed.settings ||
    typeof parsed.settings !== "object" ||
    Array.isArray(parsed.settings)
  ) {
    return false;
  }

  for (const key of SETTINGS_STORAGE_KEYS) {
    const value = parsed.settings[key];
    if (value != null && typeof value !== "string") return false;
  }

  let trackedDeals = null;
  if (parsed.version >= 2 && parsed.trackedDeals != null) {
    if (!Array.isArray(parsed.trackedDeals)) return false;
    trackedDeals = normalizeTrackedDealList(parsed.trackedDeals);
  }

  let pinnedDeals = null;
  if (parsed.version >= 3 && parsed.pinnedDeals != null) {
    if (!Array.isArray(parsed.pinnedDeals)) return false;
    pinnedDeals = normalizePinnedDealList(parsed.pinnedDeals);
  }

  for (const key of SETTINGS_STORAGE_KEYS) {
    const value = parsed.settings[key];
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, stripSecrets(key, value));
  }

  if (parsed.version >= 2) {
    if (trackedDeals && trackedDeals.length) {
      storage.setItem(TRACKED_DEALS_STORAGE_KEY, JSON.stringify(trackedDeals));
    } else {
      storage.removeItem(TRACKED_DEALS_STORAGE_KEY);
    }
  }

  if (parsed.version >= 3) {
    if (pinnedDeals && pinnedDeals.length) {
      storage.setItem(PINNED_DEALS_STORAGE_KEY, JSON.stringify(pinnedDeals));
    } else {
      storage.removeItem(PINNED_DEALS_STORAGE_KEY);
    }
  }
  return true;
}
