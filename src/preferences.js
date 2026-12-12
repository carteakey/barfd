/** JSON blob kept in sync with legacy keys for backwards compatibility and tests. */
export const UI_PREFS_STORAGE_KEY = "rfd-fyi-ui";

export const DEFAULT_UI_PREFERENCES = {
  sortMethod: "score",
  theme: "auto",
  hideSeen: false,
  hideBadDeals: false,
  hiddenMerchants: [],
  layoutWidth: "fluid",
  columns: { expires: true, tags: true, votes: true },
  showMcpInHeader: false,
  archiveOnTrack: true,
  syncToken: "",
};

/**
 * The personal sync token lives under its own key so it is never part of the
 * `rfd-fyi-ui` blob — and therefore never part of an exported settings backup.
 */
export const SYNC_TOKEN_STORAGE_KEY = "barfd-sync-token";

export const LAYOUT_WIDTHS = ["compact", "wide", "fluid"];

export const OPTIONAL_COLUMN_KEYS = ["expires", "tags", "votes"];

export const SORT_METHOD_KEYS = [
  "title",
  "dealer",
  "post_time",
  "thread_start",
  "score",
  "buzzing",
  "replies",
  "views",
];

function normalizeFromPartial(partial) {
  const p = partial || {};
  const sortMethod = SORT_METHOD_KEYS.includes(p.sortMethod)
    ? p.sortMethod
    : DEFAULT_UI_PREFERENCES.sortMethod;
  const theme = ["auto", "light", "dark"].includes(p.theme)
    ? p.theme
    : DEFAULT_UI_PREFERENCES.theme;
  const hideSeen = typeof p.hideSeen === "boolean"
    ? p.hideSeen
    : DEFAULT_UI_PREFERENCES.hideSeen;
  const hideBadDeals = typeof p.hideBadDeals === "boolean"
    ? p.hideBadDeals
    : DEFAULT_UI_PREFERENCES.hideBadDeals;
  const hiddenMerchants = [];
  const merchantKeys = new Set();
  if (Array.isArray(p.hiddenMerchants)) {
    for (const merchant of p.hiddenMerchants) {
      if (typeof merchant !== "string") continue;
      const name = merchant.trim();
      const key = name.toLowerCase();
      if (name && !merchantKeys.has(key)) {
        merchantKeys.add(key);
        hiddenMerchants.push(name);
      }
    }
  }
  const layoutWidth = LAYOUT_WIDTHS.includes(p.layoutWidth)
    ? p.layoutWidth
    : DEFAULT_UI_PREFERENCES.layoutWidth;
  const columns = {};
  for (const key of OPTIONAL_COLUMN_KEYS) {
    const value = p.columns && typeof p.columns === "object" ? p.columns[key] : undefined;
    columns[key] = typeof value === "boolean" ? value : DEFAULT_UI_PREFERENCES.columns[key];
  }
  const showMcpInHeader = typeof p.showMcpInHeader === "boolean"
    ? p.showMcpInHeader
    : DEFAULT_UI_PREFERENCES.showMcpInHeader;
  const archiveOnTrack = typeof p.archiveOnTrack === "boolean"
    ? p.archiveOnTrack
    : DEFAULT_UI_PREFERENCES.archiveOnTrack;
  const syncToken = typeof p.syncToken === "string" ? p.syncToken.trim() : "";
  return {
    sortMethod,
    theme,
    hideSeen,
    hideBadDeals,
    hiddenMerchants,
    layoutWidth,
    columns,
    showMcpInHeader,
    archiveOnTrack,
    syncToken,
  };
}

export function loadSyncToken(storage = localStorage) {
  try {
    return (storage.getItem(SYNC_TOKEN_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

/** Stores the token, or removes the key when it is empty. */
export function persistSyncToken(token, storage = localStorage) {
  const value = typeof token === "string" ? token.trim() : "";
  if (value) storage.setItem(SYNC_TOKEN_STORAGE_KEY, value);
  else storage.removeItem(SYNC_TOKEN_STORAGE_KEY);
}

function readLegacy(storage) {
  return normalizeFromPartial({
    sortMethod: storage.getItem("sortMethod"),
    theme: storage.getItem("theme"),
    syncToken: loadSyncToken(storage),
  });
}

/**
 * Reads UI preferences from localStorage. `syncToken` is read from its own key.
 * Tries the JSON blob first; on missing/invalid JSON uses legacy string keys, then defaults.
 */
export function loadUiPreferences(storage = localStorage) {
  const legacy = readLegacy(storage);
  const raw = storage.getItem(UI_PREFS_STORAGE_KEY);
  if (raw == null || raw === "") {
    return legacy;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return legacy;
    }
    // The token always comes from its own key, even if an old blob carried one.
    return normalizeFromPartial({ ...legacy, ...parsed, syncToken: legacy.syncToken });
  } catch {
    return legacy;
  }
}

/**
 * Writes UI preferences. `syncToken` is written to its own key, and only when
 * the caller passes one, so `persistUiPreferences({ theme })` leaves it alone.
 */
export function persistUiPreferences(prefs, storage = localStorage) {
  const { syncToken, ...normalized } = normalizeFromPartial(prefs);
  storage.setItem("sortMethod", normalized.sortMethod);
  storage.setItem("theme", normalized.theme);
  storage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  if (prefs && typeof prefs.syncToken === "string") persistSyncToken(syncToken, storage);
}
