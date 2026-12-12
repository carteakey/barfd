import { getDiscussionBuzz } from "./dealMeta.js";

/** Sort keys supported by the deals list (matches App sort options). */
export const SORT_KEYS = [
  "title",
  "dealer",
  "post_time",
  "thread_start",
  "score",
  "buzzing",
  "replies",
  "views",
];

function dateValue(value) {
  const time = Date.parse(value || "");
  return Number.isFinite(time) ? time : 0;
}

const SORT_FNS = {
  title: (a, b) => a.title.localeCompare(b.title),
  dealer: (a, b) => (a.Offer?.dealer_name || "").localeCompare(b.Offer?.dealer_name || ""),
  post_time: (a, b) => dateValue(b.last_post_time) - dateValue(a.last_post_time),
  thread_start: (a, b) => dateValue(b.post_time) - dateValue(a.post_time),
  score: (a, b) => (Number(b.score) || 0) - (Number(a.score) || 0),
  replies: (a, b) => (Number(b.total_replies) || 0) - (Number(a.total_replies) || 0),
  views: (a, b) => (Number(b.total_views) || 0) - (Number(a.total_views) || 0),
};

/** Regex that detects /pattern/flags syntax. */
const REGEX_LITERAL = /^\/(.+)\/([gimsuy]*)$/;

/**
 * Parses a single raw filter term and returns a descriptor.
 *
 * If the trimmed term is wrapped in /slashes/ it is treated as a regex:
 *   - Valid regex  → { regex: RegExp, literal: "", isRegexError: false }
 *   - Invalid regex → { regex: null, literal: raw, isRegexError: true }
 * Otherwise it is a plain substring:
 *   - { regex: null, literal: raw.toLowerCase(), isRegexError: false }
 *
 * An empty string returns { regex: null, literal: "", isRegexError: false }.
 *
 * @param {string} raw
 * @returns {{ regex: RegExp|null, literal: string, isRegexError: boolean }}
 */
export function parseFilterTerm(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return { regex: null, literal: "", isRegexError: false };
  }
  const match = trimmed.match(REGEX_LITERAL);
  if (match) {
    const [, pattern, flags] = match;
    try {
      const regex = new RegExp(pattern, flags);
      return { regex, literal: "", isRegexError: false };
    } catch {
      // Invalid regex — fall back to literal match with full raw string
      return { regex: null, literal: trimmed, isRegexError: true };
    }
  }
  return { regex: null, literal: trimmed.toLowerCase(), isRegexError: false };
}

/**
 * Returns topics whose title or dealer name matches every active filter term.
 * Each term is parsed by parseFilterTerm: regex terms use RegExp.test(),
 * plain terms use case-insensitive substring match.
 * @param {object[]} topics
 * @param {string[]} activeFilters
 */
export function filterTopicsByActiveFilters(topics, activeFilters) {
  if (activeFilters.length === 0) return topics;
  const parsed = activeFilters.map(parseFilterTerm);
  return topics.filter((row) => {
    const searchText = `${row.title} [${row.Offer?.dealer_name || ""}]`;
    return parsed.every(({ regex, literal }) => {
      if (regex) return regex.test(searchText);
      return searchText.toLowerCase().includes(literal);
    });
  });
}

/**
 * Returns a new array sorted by the given method (defaults to score).
 * `options.activityTopics` maps topic_id -> `/activity.json` entry for `buzzing`.
 */
export function sortTopics(topics, sortMethod, options = {}) {
  if (sortMethod === "buzzing") {
    const activityTopics = options.activityTopics || null;
    const now = options.now ?? Date.now();
    const scores = new Map(
      topics.map((topic) => [
        topic,
        getDiscussionBuzz(topic, activityTopics?.[String(topic.topic_id)] ?? null, now).buzzScore,
      ]),
    );
    return [...topics].sort((a, b) =>
      (scores.get(b) ?? 0) - (scores.get(a) ?? 0)
      || dateValue(b.last_post_time) - dateValue(a.last_post_time)
      || (Number(b.total_replies) || 0) - (Number(a.total_replies) || 0));
  }
  const fn = SORT_FNS[sortMethod] || SORT_FNS.score;
  return [...topics].sort(fn);
}

export function getFilteredSortedTopics(topics, activeFilters, sortMethod, options = {}) {
  const filtered = filterTopicsByActiveFilters(topics, activeFilters);
  return sortTopics(filtered, sortMethod, options);
}
