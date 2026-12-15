import {
  DEFAULT_COLUMN_ORDER,
  DEFAULT_COLUMNS,
  HIDEABLE_COLUMN_KEYS,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizePinnedColumns,
} from "./tableColumns.js";

/** JSON blob kept in sync with legacy keys for backwards compatibility and tests. */
export const UI_PREFS_STORAGE_KEY = "rfd-fyi-ui";

export const DEFAULT_UI_PREFERENCES = {
  sortMethod: "score",
  theme: "auto",
  hideSeen: false,
  hideBadDeals: false,
  hiddenMerchants: [],
  layoutWidth: "fluid",
  columns: { ...DEFAULT_COLUMNS },
  columnOrder: [...DEFAULT_COLUMN_ORDER],
  columnWidths: {},
  pinnedColumns: [],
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

export const OPTIONAL_COLUMN_KEYS = HIDEABLE_COLUMN_KEYS;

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

function stripMatchingQuotes(value) {
  let out = value;
  const pairs = [
    ["\"", "\""],
    ["'", "'"],
    ["\u201c", "\u201d"],
    ["\u2018", "\u2019"],
  ];
  let changed = true;
  while (changed && out.length >= 2) {
    changed = false;
    for (const [open, close] of pairs) {
      if (out.startsWith(open) && out.endsWith(close)) {
        out = out.slice(open.length, -close.length).trim();
        changed = true;
      }
    }
  }
  return out;
}

/**
 * Cleans up a user-pasted personal sync token so accidental header prefixes
 * (`Authorization: Bearer ...`, `Bearer ...`), surrounding quotes, zero-width
 * characters, or newlines don't cause 401 rejections.
 */
export function normalizeSyncToken(token) {
  if (typeof token !== "string") return "";
  // Remove invisible control / zero-width chars that iOS/iPadOS paste can carry.
  let cleaned = Array.from(token)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  cleaned = stripMatchingQuotes(cleaned);
  cleaned = cleaned.replace(/^authorization\s*:\s*/i, "").trim();
  cleaned = stripMatchingQuotes(cleaned);
  while (/^bearer(?:\s+|$)/i.test(cleaned)) {
    cleaned = cleaned.replace(/^bearer\s*/i, "").trim();
    cleaned = stripMatchingQuotes(cleaned);
  }
  return cleaned;
}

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
    const value = p.columns && typeof p.columns === "object" && !Array.isArray(p.columns) ? p.columns[key] : undefined;
    columns[key] = typeof value === "boolean" ? value : DEFAULT_UI_PREFERENCES.columns[key];
  }
  const columnOrder = normalizeColumnOrder(p.columnOrder);
  const columnWidths = normalizeColumnWidths(p.columnWidths);
  const pinnedColumns = normalizePinnedColumns(p.pinnedColumns).filter((key) => columns[key] !== false);
  const showMcpInHeader = typeof p.showMcpInHeader === "boolean"
    ? p.showMcpInHeader
    : DEFAULT_UI_PREFERENCES.showMcpInHeader;
  const archiveOnTrack = typeof p.archiveOnTrack === "boolean"
    ? p.archiveOnTrack
    : DEFAULT_UI_PREFERENCES.archiveOnTrack;
  const syncToken = normalizeSyncToken(p.syncToken);
  return {
    sortMethod,
    theme,
    hideSeen,
    hideBadDeals,
    hiddenMerchants,
    layoutWidth,
    columns,
    columnOrder,
    columnWidths,
    pinnedColumns,
    showMcpInHeader,
    archiveOnTrack,
    syncToken,
  };
}

export function loadSyncToken(storage = localStorage) {
  try {
    return normalizeSyncToken(storage.getItem(SYNC_TOKEN_STORAGE_KEY) || "");
  } catch {
    return "";
  }
}

/** Stores the normalized token, or removes the key when it is empty. */
export function persistSyncToken(token, storage = localStorage) {
  const value = normalizeSyncToken(token);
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
