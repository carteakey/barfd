const HOUR_MS = 60 * 60 * 1000;

const FRESHNESS_LEVELS = [
  { key: "fresh", label: "Fresh", icon: "bolt", maxHours: 24, description: "Last activity within 24 hours" },
  { key: "active", label: "Active", icon: "trending_up", maxHours: 7 * 24, description: "Last activity within 7 days" },
  { key: "aging", label: "Aging", icon: "schedule", maxHours: 30 * 24, description: "Last activity within 30 days" },
  { key: "stale", label: "Stale", icon: "history", maxHours: Infinity, description: "No activity in the last 30 days" },
];

function elapsedHours(dateString, now = Date.now()) {
  const timestamp = Date.parse(dateString || "");
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(now - timestamp, 0) / HOUR_MS;
}

/** Returns a compact age from the original post time. */
export function formatDealAge(dateString, now = Date.now()) {
  const hours = elapsedHours(dateString, now);
  if (hours == null) return "—";
  if (hours < 1) return "<1h";
  if (hours < 24) return `${Math.floor(hours)}h`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;

  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;

  const years = Math.floor(days / 365);
  const remainingMonths = Math.floor((days % 365) / 30);
  return `${years}y${remainingMonths ? ` ${remainingMonths}mo` : ""}`;
}

/** Classifies freshness from the last reply/activity timestamp. */
export function getFreshnessStatus(dateString, now = Date.now()) {
  const hours = elapsedHours(dateString, now);
  if (hours == null) {
    return {
      key: "unknown",
      label: "Unknown",
      icon: "help_outline",
      description: "No activity timestamp available",
    };
  }

  return FRESHNESS_LEVELS.find((level) => hours <= level.maxHours);
}

const DAY_MS = 24 * HOUR_MS;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const FULL_DATE = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });

function startOfLocalDay(time) {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Parses an offer expiry. RFD publishes date-only values (`YYYY-MM-DD`) that mean
 * "valid through that day", so those expire at the end of the local day; full
 * timestamps expire at that instant.
 */
function parseExpiry(expiresAt) {
  if (typeof expiresAt !== "string" || !expiresAt.trim()) return null;
  const dateOnly = expiresAt.trim().match(DATE_ONLY);
  if (dateOnly) {
    const [, year, month, day] = dateOnly.map(Number);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return { day: date.getTime(), end: new Date(year, month - 1, day + 1).getTime(), dateOnly: true };
  }
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(end)) return null;
  return { day: startOfLocalDay(end), end, dateOnly: false };
}

/**
 * Formats an offer expiry (`topic.Offer?.expires_at`) as a compact label with an
 * urgency bucket for styling. Returns null when the value is missing or invalid.
 */
export function formatDealExpiry(expiresAt, now = Date.now()) {
  const expiry = parseExpiry(expiresAt);
  if (!expiry) return null;

  const dateLabel = FULL_DATE.format(new Date(expiry.day));
  const remaining = expiry.end - now;
  if (remaining <= 0) {
    return { label: "Expired", urgency: "expired", title: `Expired ${dateLabel}` };
  }

  const title = `Expires ${dateLabel}`;
  const calendarDays = Math.round((expiry.day - startOfLocalDay(now)) / DAY_MS);

  if (remaining < DAY_MS) {
    // A date-only expiry under 24h away is always today (it ends at local midnight).
    if (expiry.dateOnly) return { label: "Today", urgency: "urgent", title };
    return { label: `<${Math.max(1, Math.ceil(remaining / HOUR_MS))}h`, urgency: "urgent", title };
  }

  const days = expiry.dateOnly ? calendarDays : Math.floor(remaining / DAY_MS);
  if (days <= 3) {
    return { label: `in ${days}d`, urgency: "soon", title };
  }
  return { label: MONTH_DAY.format(new Date(expiry.day)), urgency: "normal", title };
}

function voteCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

/** Summarizes up/down votes from `topic.Votes` (or legacy `topic.votes`). */
export function getVoteBreakdown(topic) {
  const votes = topic?.Votes || topic?.votes || {};
  const up = voteCount(votes.total_up);
  const down = voteCount(votes.total_down);
  const total = up + down;
  const ratio = total > 0 ? Math.round((up / total) * 100) : null;

  return {
    up,
    down,
    total,
    ratio,
    label: total > 0 ? `↑${up} ↓${down}` : "—",
    isControversial: total >= 10 && ratio < 70,
  };
}
