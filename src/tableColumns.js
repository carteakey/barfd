/**
 * Single source of truth for deal table columns: order, visibility, responsive
 * defaults, and resize bounds.
 */

export const TABLE_COLUMNS = [
  {
    key: "score",
    label: "Score",
    defaultWidth: 56,
    minWidth: 46,
    maxWidth: 120,
    hideable: true,
    sortKey: "score",
    sortTitle: "Sort by score",
    align: "right",
  },
  {
    key: "title",
    label: "Deal",
    defaultWidth: 420,
    minWidth: 280,
    maxWidth: 1400,
    hideable: false,
    sortKey: "title",
    sortTitle: "Sort by title",
    flex: true,
  },
  {
    key: "dealer",
    label: "Dealer",
    defaultWidth: 124,
    minWidth: 76,
    maxWidth: 360,
    hideable: true,
    sortKey: "dealer",
    sortTitle: "Sort by dealer",
  },
  {
    key: "tags",
    label: "Tags",
    settingsLabel: "Tags (AI enrichment)",
    defaultWidth: 130,
    minWidth: 80,
    maxWidth: 340,
    hideable: true,
    responsiveClass: "col-tags",
    responsiveMaxWidth: 1399.98,
    headerTitle: "AI-generated categories; click one to filter",
  },
  {
    key: "votes",
    label: "Votes",
    settingsLabel: "Vote breakdown",
    defaultWidth: 86,
    minWidth: 64,
    maxWidth: 180,
    hideable: true,
    responsiveClass: "col-votes",
    responsiveMaxWidth: 1639.98,
    align: "right",
    headerTitle: "Up and down votes",
  },
  {
    key: "replies",
    label: "Replies",
    defaultWidth: 66,
    minWidth: 52,
    maxWidth: 140,
    hideable: true,
    sortKey: "replies",
    sortTitle: "Sort by replies",
    align: "right",
  },
  {
    key: "views",
    label: "Views",
    defaultWidth: 68,
    minWidth: 54,
    maxWidth: 150,
    hideable: true,
    sortKey: "views",
    sortTitle: "Sort by views",
    responsiveClass: "col-views",
    responsiveMaxWidth: 1279.98,
    align: "right",
  },
  {
    key: "posted",
    label: "Posted",
    defaultWidth: 104,
    minWidth: 80,
    maxWidth: 180,
    hideable: true,
    sortKey: "thread_start",
    sortTitle: "Sort by thread start",
    responsiveClass: "col-posted",
    responsiveMaxWidth: 1279.98,
  },
  {
    key: "last_reply",
    label: "Last reply",
    defaultWidth: 104,
    minWidth: 80,
    maxWidth: 180,
    hideable: true,
    sortKey: "post_time",
    sortTitle: "Sort by last reply",
    responsiveClass: "col-last-reply",
    responsiveMaxWidth: 959.98,
  },
  {
    key: "expires",
    label: "Expires",
    defaultWidth: 80,
    minWidth: 60,
    maxWidth: 160,
    hideable: true,
    responsiveClass: "col-expires",
    responsiveMaxWidth: 1279.98,
    headerTitle: "Offer expiry",
  },
  {
    key: "status",
    label: "Status",
    defaultWidth: 92,
    minWidth: 70,
    maxWidth: 180,
    hideable: true,
    headerTitle: "Hot: discussing now · Fresh: ≤24h · Active: ≤7d · Aging: ≤30d · Stale: >30d",
  },
  {
    key: "age",
    label: "Age",
    defaultWidth: 58,
    minWidth: 46,
    maxWidth: 120,
    hideable: true,
    responsiveClass: "col-age",
    responsiveMaxWidth: 1279.98,
    headerTitle: "Time since original post",
  },
  {
    key: "links",
    label: "Links",
    defaultWidth: 148,
    minWidth: 128,
    maxWidth: 220,
    hideable: true,
  },
];

export const TABLE_COLUMN_MAP = Object.fromEntries(TABLE_COLUMNS.map((col) => [col.key, col]));

export const DEFAULT_COLUMN_ORDER = TABLE_COLUMNS.map((col) => col.key);

export const HIDEABLE_COLUMN_KEYS = TABLE_COLUMNS.filter((col) => col.hideable).map((col) => col.key);

export const RESPONSIVE_COLUMN_KEYS = TABLE_COLUMNS
  .filter((col) => col.responsiveMaxWidth != null)
  .map((col) => col.key);

export const DEFAULT_COLUMNS = Object.fromEntries(HIDEABLE_COLUMN_KEYS.map((key) => [key, true]));

/** Clamps a user-supplied pixel width to the column's valid range. */
export function clampColumnWidth(key, width) {
  const col = TABLE_COLUMN_MAP[key];
  if (!col) return null;
  const num = Number(width);
  if (!Number.isFinite(num)) return null;
  return Math.round(Math.min(Math.max(num, col.minWidth), col.maxWidth));
}

/** Normalizes a stored column order, dropping unknown keys and appending any missing ones. */
export function normalizeColumnOrder(order) {
  const seen = new Set();
  const normalized = [];
  if (Array.isArray(order)) {
    for (const key of order) {
      if (typeof key === "string" && TABLE_COLUMN_MAP[key] && !seen.has(key)) {
        seen.add(key);
        normalized.push(key);
      }
    }
  }
  for (const key of DEFAULT_COLUMN_ORDER) {
    if (!seen.has(key)) normalized.push(key);
  }
  return normalized;
}

/** Normalizes a sparse map of custom column widths. */
export function normalizeColumnWidths(widths) {
  const normalized = {};
  if (!widths || typeof widths !== "object" || Array.isArray(widths)) return normalized;
  for (const key of DEFAULT_COLUMN_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(widths, key)) continue;
    const clamped = clampColumnWidth(key, widths[key]);
    if (clamped !== null) normalized[key] = clamped;
  }
  return normalized;
}

/** Normalizes the list of responsive columns the user explicitly pinned visible on narrow viewports. */
export function normalizePinnedColumns(pinned) {
  if (!Array.isArray(pinned)) return [];
  const seen = new Set();
  const normalized = [];
  for (const key of pinned) {
    if (typeof key === "string" && RESPONSIVE_COLUMN_KEYS.includes(key) && !seen.has(key)) {
      seen.add(key);
      normalized.push(key);
    }
  }
  return normalized;
}

/** Moves `fromKey` to `toKey`'s index in `order`, returning a new normalized order array. */
export function reorderColumns(order, fromKey, toKey) {
  const next = normalizeColumnOrder(order);
  const fromIndex = next.indexOf(fromKey);
  const toIndex = next.indexOf(toKey);
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return next;
  next.splice(fromIndex, 1);
  next.splice(toIndex, 0, fromKey);
  return next;
}

/** True when a responsive column is hidden by the viewport breakpoint unless explicitly pinned. */
export function isColumnAutoHidden(key, viewportWidth, pinnedColumns = []) {
  const col = TABLE_COLUMN_MAP[key];
  if (!col || col.responsiveMaxWidth == null) return false;
  if (!Number.isFinite(viewportWidth)) return false;
  if (Array.isArray(pinnedColumns) && pinnedColumns.includes(key)) return false;
  return viewportWidth <= col.responsiveMaxWidth;
}
