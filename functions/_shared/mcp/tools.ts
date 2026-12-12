import { readActivity, topicBuzzScore, type ActivityDocument } from "../activity";
import { ENRICHMENT_KEY, parseEnrichment, type EnrichmentDocument } from "../enrichment";
import {
  MAX_PINNED_DEALS,
  createPinnedDeal,
  readPinnedDeals,
  sortPinnedDeals,
  writePinnedDeals,
  type PinnedDeal,
} from "../pins";
import { readRefreshStatusJson, readTopics, type Env, type Topic } from "../topics";
import {
  MAX_TRACKED_DEALS,
  TRACKED_DEAL_STATUSES,
  TRACKED_DEAL_TYPES,
  createTrackedDeal,
  isTrackedDealDue,
  readTrackedDeals,
  sortTrackedDeals,
  summarizeTrackedDeals,
  todayIso,
  updateTrackedDeal,
  writeTrackedDeals,
  type TrackedDeal,
} from "../tracker";
import {
  FRESHNESS_KEYS,
  SEARCH_SORT_KEYS,
  addMonitor,
  deleteMonitor,
  findMonitor,
  markSeen,
  readMonitors,
  unseenTopicIds,
  writeMonitors,
  type DealSearchParams,
  type FreshnessKey,
  type SavedMonitor,
  type SearchSortKey,
} from "./monitors";
import { InvalidParamsError, textResult, type ObjectSchema, type PropertySchema, type ToolDefinition } from "./protocol";

export const RFD_THREAD_BASE = "https://forums.redflagdeals.com";

/** Matches checked per monitor run; mirrors the legacy rfd-mcp server. */
const MONITOR_MATCH_LIMIT = 100;
const MAX_FILTER_LENGTH = 200;

export interface ToolContext {
  env: Env;
  now: Date;
  /** Whether the caller passed a valid bearer token; gates regex filters. */
  authenticated: boolean;
}

// --- Search ------------------------------------------------------------------

const HOUR_MS = 60 * 60 * 1000;
/** Same tiers as `src/dealMeta.js`, measured from the last reply. */
const FRESHNESS_MAX_HOURS: Record<FreshnessKey, number> = {
  fresh: 24,
  active: 7 * 24,
  aging: 30 * 24,
  stale: Infinity,
};

export function freshnessOf(topic: Topic, now: Date): FreshnessKey | "unknown" {
  const timestamp = Date.parse(topic.last_post_time || topic.post_time || "");
  if (!Number.isFinite(timestamp)) return "unknown";
  const hours = Math.max(now.getTime() - timestamp, 0) / HOUR_MS;
  return FRESHNESS_KEYS.find((key) => hours <= FRESHNESS_MAX_HOURS[key]) ?? "stale";
}

const REGEX_LITERAL = /^\/(.+)\/([gimsuy]*)$/;
/** Regex filters longer than this are matched literally. */
export const MAX_REGEX_LENGTH = 64;
/**
 * A group containing a quantifier that is itself quantified, such as `(a+)+`
 * or `(.*.*)*`: the shape behind catastrophic backtracking. A heuristic, not
 * a proof of safety, which is why regexes are also limited to authenticated
 * callers.
 */
const NESTED_QUANTIFIER = /\([^)]*[*+}][^)]*\)\s*[*+{?]/;

export function isUnsafeRegex(pattern: string): boolean {
  return pattern.length > MAX_REGEX_LENGTH || NESTED_QUANTIFIER.test(pattern);
}

/**
 * `/pattern/flags` is a regex, anything else a case-insensitive substring,
 * as in `src/filterTopics.js`. An invalid regex falls back to a literal match.
 *
 * Regexes run only when `allowRegex` is set and the pattern passes
 * `isUnsafeRegex`; otherwise the whole term is matched literally. Running an
 * anonymous caller's regex over every cached title would let one request pin
 * the isolate with catastrophic backtracking, and the self-hosted
 * `wrangler pages dev` deployment has no CPU limit to stop it.
 */
export function matchesFilter(searchText: string, rawFilter: string, allowRegex = false): boolean {
  const filter = rawFilter.trim();
  if (!filter) return true;
  const literal = allowRegex ? filter.match(REGEX_LITERAL) : null;
  if (literal && !isUnsafeRegex(literal[1])) {
    try {
      // Drop g/y: they make test() stateful across topics.
      return new RegExp(literal[1], literal[2].replace(/[gy]/g, "")).test(searchText);
    } catch {
      return searchText.toLowerCase().includes(filter.toLowerCase());
    }
  }
  return searchText.toLowerCase().includes(filter.toLowerCase());
}

function dateValue(value: string | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

const SORTERS: Record<Exclude<SearchSortKey, "buzzing">, (a: Topic, b: Topic) => number> = {
  score: (a, b) => (Number(b.score) || 0) - (Number(a.score) || 0),
  title: (a, b) => a.title.localeCompare(b.title),
  post_time: (a, b) => dateValue(b.last_post_time) - dateValue(a.last_post_time),
  thread_start: (a, b) => dateValue(b.post_time) - dateValue(a.post_time),
  replies: (a, b) => (Number(b.total_replies) || 0) - (Number(a.total_replies) || 0),
  views: (a, b) => (Number(b.total_views) || 0) - (Number(a.total_views) || 0),
};

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#/, "").toLowerCase();
}

export function topicTags(topic: Topic, enrichment: EnrichmentDocument): string[] {
  const tags = enrichment.topics[String(topic.topic_id)]?.tags;
  return Array.isArray(tags) ? tags : [];
}

export function searchTopics(
  topics: Topic[],
  enrichment: EnrichmentDocument,
  params: DealSearchParams,
  limit: number,
  now: Date,
  { allowRegex = false, activity }: { allowRegex?: boolean; activity?: ActivityDocument } = {},
): Topic[] {
  const filters = [params.query, ...(params.filters ?? [])].filter((filter): filter is string => Boolean(filter?.trim()));
  const dealer = params.dealer?.trim().toLowerCase();
  const tag = params.tag ? normalizeTag(params.tag) : "";

  const matched = topics.filter((topic) => {
    if (dealer && !(topic.Offer?.dealer_name ?? "").toLowerCase().includes(dealer)) return false;
    const score = Number(topic.score) || 0;
    if (params.min_score !== undefined && score < params.min_score) return false;
    if (params.max_score !== undefined && score > params.max_score) return false;
    if (params.freshness && freshnessOf(topic, now) !== params.freshness) return false;
    if (tag && !topicTags(topic, enrichment).some((candidate) => candidate.toLowerCase() === tag)) return false;
    const searchText = `${topic.title} [${topic.Offer?.dealer_name ?? ""}]`;
    return filters.every((filter) => matchesFilter(searchText, filter, allowRegex));
  });

  if (params.sort === "buzzing") {
    const scores = new Map(matched.map((topic) => [topic.topic_id, topicBuzzScore(topic, activity, now)]));
    return [...matched]
      .sort((a, b) =>
        (scores.get(b.topic_id) ?? 0) - (scores.get(a.topic_id) ?? 0)
        || dateValue(b.last_post_time) - dateValue(a.last_post_time)
        || (Number(b.total_replies) || 0) - (Number(a.total_replies) || 0))
      .slice(0, limit);
  }
  return [...matched].sort(SORTERS[params.sort] ?? SORTERS.score).slice(0, limit);
}

// --- Formatting --------------------------------------------------------------

export function threadUrl(topic: Topic): string {
  const path = topic.web_path || `/${topic.topic_id}/`;
  return `${RFD_THREAD_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

function formatDeal(topic: Topic, enrichment: EnrichmentDocument, index: number): string {
  const dealer = topic.Offer?.dealer_name ? ` — ${topic.Offer.dealer_name}` : "";
  const stats = [
    `ID: ${topic.topic_id}`,
    `Score: ${topic.score ?? 0}`,
    `Replies: ${topic.total_replies ?? 0}`,
    `Views: ${topic.total_views ?? 0}`,
    ...(topic.Offer?.expires_at ? [`Expires: ${topic.Offer.expires_at}`] : []),
  ];
  const tags = topicTags(topic, enrichment);
  return [
    `${index + 1}. **${topic.title}**${dealer}`,
    `   ${stats.join(" | ")}`,
    `   Posted: ${topic.post_time ?? "unknown"} | Last reply: ${topic.last_post_time ?? "unknown"}`,
    ...(tags.length > 0 ? [`   Tags: ${tags.map((tag) => `#${tag}`).join(" ")}`] : []),
    `   Thread: ${threadUrl(topic)}`,
    ...(topic.Offer?.url ? [`   Offer: ${topic.Offer.url}`] : []),
  ].join("\n");
}

function describeSearch(params: DealSearchParams): string {
  const filters = [params.query, ...(params.filters ?? [])].filter((value) => value?.trim());
  const parts = [filters.length > 0 ? JSON.stringify(filters.join(" + ")) : "all deals"];
  if (params.dealer) parts.push(`dealer=${JSON.stringify(params.dealer)}`);
  if (params.tag) parts.push(`tag=#${normalizeTag(params.tag)}`);
  if (params.freshness) parts.push(`freshness=${params.freshness}`);
  if (params.min_score !== undefined) parts.push(`min score=${params.min_score}`);
  if (params.max_score !== undefined) parts.push(`max score=${params.max_score}`);
  parts.push(`sort=${params.sort}`);
  return parts.join(", ");
}

function formatTrackedDeal(item: TrackedDeal, today: string): string {
  const due = isTrackedDealDue(item, today) ? " ⏰ DUE" : "";
  const value = [item.expected_value, item.expected_amount !== null ? `$${item.expected_amount.toFixed(2)}` : ""]
    .filter(Boolean).join(" / ");
  const spent = item.spent_amount !== undefined ? ` | Spent: $${item.spent_amount.toFixed(2)}` : "";
  const dates = item.status === "used"
    ? `  Used: ${item.signed_up_at}`
    : `  Signed up: ${item.signed_up_at} | Follow up: ${item.follow_up_at}${item.deadline_at ? ` | Deadline: ${item.deadline_at}` : ""}`;
  return [
    `- **${item.title}**${item.dealer ? ` — ${item.dealer}` : ""} [${item.status}]${due}`,
    `  ID: ${item.id} | Type: ${item.type}${spent}${value ? ` | ${item.status === "used" ? "Saved" : "Expected"}: ${value}` : ""}`,
    dates,
    ...(item.topic_id ? [`  Topic: ${item.topic_id}`] : []),
    ...(item.thread_url ? [`  Thread: ${item.thread_url}`] : []),
    ...(item.offer_url ? [`  Offer: ${item.offer_url}`] : []),
    ...(item.notes ? [`  Notes: ${item.notes.replace(/\n/g, "\n         ")}`] : []),
  ].join("\n");
}

function formatPinnedDeal(
  item: PinnedDeal,
  live: Topic | undefined,
  enrichment: EnrichmentDocument | undefined,
  now: Date,
): string {
  const title = live?.title ?? item.title;
  const dealer = live?.Offer?.dealer_name ?? item.dealer;
  const stats = live
    ? [
        `Topic: ${item.topic_id}`,
        `Score: ${live.score ?? 0}`,
        `Replies: ${live.total_replies ?? 0}`,
        `Freshness: ${freshnessOf(live, now)}`,
        ...(live.Offer?.expires_at ? [`Expires: ${live.Offer.expires_at}`] : []),
      ]
    : [
        `Topic: ${item.topic_id}`,
        ...(item.score !== undefined ? [`Score: ${item.score}`] : []),
        "off-feed snapshot",
      ];
  const tags = live && enrichment ? topicTags(live, enrichment) : [];
  const thread = live ? threadUrl(live) : item.thread_url;
  const offer = (live && isHttpUrl(live.Offer?.url) ? live.Offer.url : undefined) ?? item.offer_url;
  return [
    `- **${title}**${dealer ? ` — ${dealer}` : ""}${live ? "" : " [off-feed]"}`,
    `  ${stats.join(" | ")}`,
    `  Pinned: ${item.pinned_at.slice(0, 10)}`,
    ...(tags.length > 0 ? [`  Tags: ${tags.map((tag) => `#${tag}`).join(" ")}`] : []),
    ...(thread ? [`  Thread: ${thread}`] : []),
    ...(offer ? [`  Offer: ${offer}`] : []),
  ].join("\n");
}

// --- Schemas -----------------------------------------------------------------

const searchProperties: Record<string, PropertySchema> = {
  query: {
    type: "string",
    description: "Text matched against deal titles and retailer names. With a valid bearer token, /regular expression/flags is honoured too (at most 64 characters, no nested quantifiers); otherwise it is matched literally.",
    default: "",
    maxLength: MAX_FILTER_LENGTH,
  },
  filters: {
    type: "array",
    items: { type: "string" },
    description: "Additional filters, same syntax as query; every filter must match, like the frontend's filter chips",
  },
  dealer: { type: "string", description: "Retailer name filter (case-insensitive substring)", maxLength: MAX_FILTER_LENGTH },
  tag: { type: "string", description: "Category tag from /enrichment.json, such as computing or groceries (leading # optional)" },
  freshness: {
    type: "string",
    enum: FRESHNESS_KEYS,
    description: "Last-reply age: fresh (<24h), active (<7d), aging (<30d), stale (older)",
  },
  min_score: { type: "number", description: "Minimum community score (upvotes minus downvotes)" },
  max_score: { type: "number", description: "Maximum community score" },
  sort: {
    type: "string",
    enum: SEARCH_SORT_KEYS,
    default: "score",
    description: "Sort order: score, buzzing (most actively discussed right now), title, post_time (latest reply), thread_start, replies, or views",
  },
};

const topicIdProperty: PropertySchema = {
  type: ["string", "number"],
  description: "RedFlagDeals topic ID",
};

const trackerFieldProperties: Record<string, PropertySchema> = {
  type: { type: "string", enum: TRACKED_DEAL_TYPES, description: "Kind of follow-up" },
  expected_value: { type: "string", description: "Free-text expected reward or savings, such as \"$50 GC\" or \"5% back\"" },
  expected_amount: { type: ["number", "string"], description: "Expected reward or savings dollar value ($)" },
  spent_amount: { type: ["number", "string"], description: "Amount spent on the deal ($)" },
  follow_up_at: { type: "string", description: "Date to check on this deal (YYYY-MM-DD)" },
  deadline_at: { type: "string", description: "Hard deadline, such as the last day to claim (YYYY-MM-DD)" },
  status: { type: "string", enum: TRACKED_DEAL_STATUSES, description: "Current status" },
  notes: { type: "string", description: "Free-form notes" },
};

function schema(properties: Record<string, PropertySchema>, required: string[] = []): ObjectSchema {
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false };
}

// --- Helpers -----------------------------------------------------------------

async function readEnrichment(env: Env): Promise<EnrichmentDocument> {
  return parseEnrichment(await env.TOPICS_KV.get(ENRICHMENT_KEY));
}

function searchParams(args: Record<string, unknown>): DealSearchParams {
  const params: DealSearchParams = {
    query: (args.query as string | undefined) ?? "",
    sort: (args.sort as SearchSortKey | undefined) ?? "score",
  };
  if (Array.isArray(args.filters)) {
    const filters = (args.filters as string[]).filter((filter) => filter.trim());
    if (filters.some((filter) => filter.length > MAX_FILTER_LENGTH)) {
      throw new InvalidParamsError(`each filter must be at most ${MAX_FILTER_LENGTH} characters`);
    }
    if (filters.length > 0) params.filters = filters;
  }
  for (const key of ["dealer", "tag"] as const) {
    if (typeof args[key] === "string" && (args[key] as string).trim()) params[key] = (args[key] as string).trim();
  }
  if (args.freshness) params.freshness = args.freshness as FreshnessKey;
  if (typeof args.min_score === "number") params.min_score = args.min_score;
  if (typeof args.max_score === "number") params.max_score = args.max_score;
  return params;
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function findTopic(topics: Topic[], topicId: unknown): Topic | undefined {
  const id = String(topicId).trim();
  return topics.find((topic) => String(topic.topic_id) === id);
}

// --- Tools -------------------------------------------------------------------

export const PUBLIC_TOOLS: ToolDefinition<ToolContext>[] = [
  {
    name: "search_deals",
    description: "Search cached RedFlagDeals hot deals by text or /regex/, retailer, category tag, freshness and score.",
    personal: false,
    inputSchema: schema({
      ...searchProperties,
      limit: { type: "integer", minimum: 1, maximum: 100, default: 20, description: "Maximum results (1-100, default 20)" },
    }),
    async handler(args, { env, now, authenticated }) {
      const params = searchParams(args);
      const [topics, enrichment, activity] = await Promise.all([
        readTopics(env),
        readEnrichment(env),
        params.sort === "buzzing" ? readActivity(env) : Promise.resolve(undefined),
      ]);
      const deals = searchTopics(topics, enrichment, params, args.limit as number, now, { allowRegex: authenticated, activity });
      if (deals.length === 0) return textResult(`No RFD deals found for ${describeSearch(params)}.`);
      return textResult(`Found ${deals.length} RFD deal(s) for ${describeSearch(params)}:\n\n${
        deals.map((deal, index) => formatDeal(deal, enrichment, index)).join("\n\n")}`);
    },
  },
  {
    name: "get_deal",
    description: "Get one cached RedFlagDeals deal by topic ID, with its category tags and raw cached data.",
    personal: false,
    inputSchema: schema({ topic_id: topicIdProperty }, ["topic_id"]),
    async handler(args, { env, now }) {
      const [topics, enrichment] = await Promise.all([readTopics(env), readEnrichment(env)]);
      const deal = findTopic(topics, args.topic_id);
      if (!deal) return textResult(`RFD deal ${JSON.stringify(String(args.topic_id))} was not found in the cached topics feed.`);

      const entry = enrichment.topics[String(deal.topic_id)];
      const details = [
        `# ${deal.title}`,
        "",
        `**Topic ID:** ${deal.topic_id}`,
        `**Score:** ${deal.score ?? 0}`,
        ...(deal.Offer?.dealer_name ? [`**Retailer:** ${deal.Offer.dealer_name}`] : []),
        `**Posted:** ${deal.post_time ?? "unknown"}`,
        `**Last reply:** ${deal.last_post_time ?? "unknown"} (${freshnessOf(deal, now)})`,
        `**Replies:** ${deal.total_replies ?? 0}`,
        `**Views:** ${deal.total_views ?? 0}`,
        ...(deal.Offer?.expires_at ? [`**Expires:** ${deal.Offer.expires_at}`] : []),
        ...(entry?.tags?.length ? [`**Tags:** ${entry.tags.map((tag) => `#${tag}`).join(" ")}`] : []),
        "",
        `**Thread:** ${threadUrl(deal)}`,
        ...(deal.Offer?.url ? [`**Direct offer:** ${deal.Offer.url}`] : []),
        "",
        ...(entry ? [`Enrichment:\n${JSON.stringify(entry, null, 2)}`, ""] : []),
        `Cached topic data:\n${JSON.stringify(deal, null, 2)}`,
      ];
      return textResult(details.join("\n"));
    },
  },
  {
    name: "list_top_dealers",
    description: "List retailers with the most cached RFD deals, with their top and average scores.",
    personal: false,
    inputSchema: schema({
      limit: { type: "integer", minimum: 1, maximum: 50, default: 15, description: "Maximum dealers (1-50, default 15)" },
    }),
    async handler(args, { env }) {
      const dealers = new Map<string, { count: number; top: number; total: number }>();
      for (const topic of await readTopics(env)) {
        const name = topic.Offer?.dealer_name?.trim();
        if (!name) continue;
        const score = Number(topic.score) || 0;
        const stats = dealers.get(name) ?? { count: 0, top: -Infinity, total: 0 };
        stats.count += 1;
        stats.top = Math.max(stats.top, score);
        stats.total += score;
        dealers.set(name, stats);
      }
      if (dealers.size === 0) return textResult("No dealers found in the cached topics feed.");

      const ranked = [...dealers.entries()]
        .sort(([nameA, a], [nameB, b]) => b.count - a.count || b.top - a.top || nameA.localeCompare(nameB))
        .slice(0, args.limit as number);
      const lines = ranked.map(([name, stats], index) =>
        `${index + 1}. **${name}** — ${stats.count} deal(s) | top score ${stats.top} | avg score ${(stats.total / stats.count).toFixed(1)}`);
      return textResult(`## Top RFD dealers\n\n${lines.join("\n")}`);
    },
  },
  {
    name: "deal_stats",
    description: "Summarize the cached RFD deal feed: totals, last refresh, freshness tiers and most common tags.",
    personal: false,
    inputSchema: schema({}),
    async handler(_args, { env, now }) {
      const [topics, enrichment, statusJson] = await Promise.all([readTopics(env), readEnrichment(env), readRefreshStatusJson(env)]);
      let status: Record<string, unknown> = {};
      try {
        status = JSON.parse(statusJson) ?? {};
      } catch {
        status = {};
      }

      const freshness: Record<string, number> = { fresh: 0, active: 0, aging: 0, stale: 0, unknown: 0 };
      const tagCounts = new Map<string, number>();
      let tagged = 0;
      for (const topic of topics) {
        freshness[freshnessOf(topic, now)] += 1;
        const tags = topicTags(topic, enrichment);
        if (tags.length > 0) tagged += 1;
        for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
      const topTags = [...tagCounts.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 5);

      const lines = [
        "## RFD deal cache",
        "",
        `**Cached deals:** ${topics.length}`,
        `**Last refresh:** ${status.completed_at ?? "never"} (${status.ok ? "ok" : "not ok"})`,
        ...(status.attempted_at && status.attempted_at !== status.completed_at ? [`**Last attempt:** ${status.attempted_at}`] : []),
        `**Refreshed / stored:** ${status.refreshed ?? 0} / ${status.stored ?? 0}`,
        ...(status.error ? [`**Refresh error:** ${status.error}`] : []),
        "",
        "**Freshness:** " + Object.entries(freshness)
          .filter(([key, count]) => key !== "unknown" || count > 0)
          .map(([key, count]) => `${key} ${count}`).join(" | "),
      ];
      if (topTags.length > 0) {
        lines.push(
          `**Tagged deals:** ${tagged} (vocabulary v${enrichment.vocabulary_version})`,
          `**Top tags:** ${topTags.map(([tag, count]) => `#${tag} ${count}`).join(", ")}`,
        );
      }
      return textResult(lines.join("\n"));
    },
  },
];

export const PERSONAL_TOOLS: ToolDefinition<ToolContext>[] = [
  {
    name: "monitor_search",
    description: "Save a named RFD search monitor; check_monitors then reports only deals it has not reported before.",
    personal: true,
    inputSchema: schema({
      name: { type: "string", description: "Name for this saved search", maxLength: 100 },
      ...searchProperties,
    }, ["name"]),
    async handler(args, { env, now }) {
      const params = searchParams(args);
      try {
        const monitor = await addMonitor(env, args.name as string, params, now);
        return textResult([
          `Monitor ${JSON.stringify(monitor.name)} saved.`,
          `ID: ${monitor.id}`,
          `Search: ${describeSearch(params)}`,
          "Use check_monitors to look for new RFD deals.",
        ].join("\n"));
      } catch (error) {
        return textResult(`Error saving monitor: ${(error as Error).message}`, true);
      }
    },
  },
  {
    name: "check_monitors",
    description: "Run saved monitors and return deals not seen on a previous check, then mark them seen.",
    personal: true,
    inputSchema: schema({
      monitor_name: { type: "string", description: "Check one monitor by name; omit to check all" },
    }),
    async handler(args, { env, now }) {
      const monitors = await readMonitors(env);
      const name = typeof args.monitor_name === "string" ? args.monitor_name.trim() : "";
      const targets = name ? [findMonitor(monitors, name)].filter((monitor): monitor is SavedMonitor => Boolean(monitor)) : monitors;
      if (targets.length === 0) {
        return textResult(name
          ? `Monitor ${JSON.stringify(name)} was not found.`
          : "No monitors saved. Use monitor_search to create one.");
      }

      const [topics, enrichment] = await Promise.all([readTopics(env), readEnrichment(env)]);
      const updated = new Map<string, SavedMonitor>();
      const sections: string[] = [];
      for (const monitor of targets) {
        // Personal tool, so the caller is authenticated.
        const matches = searchTopics(topics, enrichment, monitor.params, MONITOR_MATCH_LIMIT, now, { allowRegex: true });
        const fresh = unseenTopicIds(monitor, matches.map((topic) => String(topic.topic_id)));
        updated.set(monitor.id, markSeen(monitor, fresh, now));
        if (fresh.length === 0) {
          sections.push(`### ${monitor.name} — no new deals`);
          continue;
        }
        const freshSet = new Set(fresh);
        const deals = matches.filter((topic) => freshSet.has(String(topic.topic_id)));
        sections.push(`### 🔔 ${monitor.name} — ${deals.length} new deal(s)\n\n${
          deals.map((deal, index) => formatDeal(deal, enrichment, index)).join("\n\n")}`);
      }

      await writeMonitors(env, monitors.map((monitor) => updated.get(monitor.id) ?? monitor));
      return textResult(sections.join("\n\n---\n\n"));
    },
  },
  {
    name: "list_monitors",
    description: "List saved RFD search monitors.",
    personal: true,
    inputSchema: schema({}),
    async handler(_args, { env }) {
      const monitors = await readMonitors(env);
      if (monitors.length === 0) return textResult("No monitors saved. Use monitor_search to create one.");
      const lines = monitors.map((monitor) => [
        `- **${monitor.name}** — ${describeSearch(monitor.params)}`,
        `  Created: ${monitor.createdAt} | Last checked: ${monitor.lastChecked ?? "never"}`,
        `  Seen: ${monitor.seenTopicIds.length} deal IDs`,
      ].join("\n"));
      return textResult(`## Saved RFD monitors\n\n${lines.join("\n\n")}`);
    },
  },
  {
    name: "delete_monitor",
    description: "Delete a saved RFD search monitor by name.",
    personal: true,
    inputSchema: schema({ name: { type: "string", description: "Name of the monitor to delete" } }, ["name"]),
    async handler(args, { env }) {
      const name = (args.name as string).trim();
      return textResult(await deleteMonitor(env, name)
        ? `Monitor ${JSON.stringify(name)} deleted.`
        : `Monitor ${JSON.stringify(name)} was not found.`);
    },
  },
  {
    name: "track_deal",
    description: "Track a deal that needs follow-up (cashback, sign-up bonus, rebate...). Given a topic_id, title, dealer and links are filled from the cached deal.",
    personal: true,
    inputSchema: schema({
      topic_id: topicIdProperty,
      title: { type: "string", description: "What to track; defaults to the deal title when topic_id is given" },
      dealer: { type: "string", description: "Retailer" },
      thread_url: { type: "string", description: "RFD thread URL" },
      offer_url: { type: "string", description: "Direct offer URL" },
      ...trackerFieldProperties,
      signed_up_at: { type: "string", description: "When you signed up or bought (YYYY-MM-DD, default today)" },
    }, ["follow_up_at"]),
    async handler(args, { env, now }) {
      const input: Record<string, unknown> = { ...args };
      if (args.topic_id !== undefined) {
        const topic = findTopic(await readTopics(env), args.topic_id);
        if (topic) {
          input.title ??= topic.title;
          input.dealer ??= topic.Offer?.dealer_name;
          input.thread_url ??= threadUrl(topic);
          // Cached offer URLs are not validated on refresh; skip one that
          // would fail validation rather than reject a call that never sent it.
          if (input.offer_url === undefined && isHttpUrl(topic.Offer?.url)) input.offer_url = topic.Offer?.url;
        } else if (input.title === undefined) {
          return textResult(`RFD deal ${JSON.stringify(String(args.topic_id))} is not cached; pass a title to track it anyway.`, true);
        }
      }

      const created = createTrackedDeal(input, now);
      if (!created.ok) return textResult(`Invalid tracked deal: ${created.error}`, true);
      const items = await readTrackedDeals(env);
      if (items.length >= MAX_TRACKED_DEALS) {
        return textResult(`At most ${MAX_TRACKED_DEALS} tracked deals can be stored. Delete some first.`, true);
      }
      await writeTrackedDeals(env, [...items, created.value]);
      return textResult(`Tracking deal:\n\n${formatTrackedDeal(created.value, todayIso(now))}`);
    },
  },
  {
    name: "log_used_deal",
    description: "Quickly log a deal you bought or used with optional money spent and saved (no follow-up date required). Hydrates title, dealer and links when topic_id is cached.",
    personal: true,
    inputSchema: schema({
      topic_id: topicIdProperty,
      title: { type: "string", description: "Deal title; defaults to cached title when topic_id is given" },
      dealer: { type: "string", description: "Retailer" },
      thread_url: { type: "string", description: "RFD thread URL" },
      offer_url: { type: "string", description: "Direct offer URL" },
      spent_amount: { type: ["number", "string"], description: "Amount spent ($)" },
      saved_amount: { type: ["number", "string"], description: "Estimated amount saved or earned back ($)" },
      used_at: { type: "string", description: "Date used (YYYY-MM-DD, default today)" },
      notes: { type: "string", description: "Optional note" },
    }),
    async handler(args, { env, now }) {
      const input: Record<string, unknown> = {
        ...args,
        status: "used",
        ...(args.saved_amount !== undefined ? { expected_amount: args.saved_amount } : {}),
        ...(args.used_at !== undefined ? { signed_up_at: args.used_at } : {}),
      };
      if (args.topic_id !== undefined) {
        const topic = findTopic(await readTopics(env), args.topic_id);
        if (topic) {
          input.title ??= topic.title;
          input.dealer ??= topic.Offer?.dealer_name;
          input.thread_url ??= threadUrl(topic);
          if (input.offer_url === undefined && isHttpUrl(topic.Offer?.url)) input.offer_url = topic.Offer?.url;
        } else if (input.title === undefined) {
          return textResult(`RFD deal ${JSON.stringify(String(args.topic_id))} is not cached; pass a title to log it anyway.`, true);
        }
      }

      const created = createTrackedDeal(input, now);
      if (!created.ok) return textResult(`Invalid used deal: ${created.error}`, true);
      const items = await readTrackedDeals(env);
      if (items.length >= MAX_TRACKED_DEALS) {
        return textResult(`At most ${MAX_TRACKED_DEALS} tracked deals can be stored. Delete some first.`, true);
      }
      await writeTrackedDeals(env, [...items, created.value]);
      return textResult(`Logged used deal:\n\n${formatTrackedDeal(created.value, todayIso(now))}`);
    },
  },
  {
    name: "list_tracked_deals",
    description: "List tracked and used deals with what is due for follow-up plus pending, saved/collected and spent dollar totals.",
    personal: true,
    inputSchema: schema({
      status: {
        type: "string",
        enum: ["due", ...TRACKED_DEAL_STATUSES, "all"],
        default: "all",
        description: "due (open and follow-up date reached), a specific status (including used), or all",
      },
    }),
    async handler(args, { env, now }) {
      const today = todayIso(now);
      const items = await readTrackedDeals(env);
      const status = args.status as string;
      const selected = sortTrackedDeals(items.filter((item) =>
        status === "all" ? true : status === "due" ? isTrackedDealDue(item, today) : item.status === status));
      const summary = summarizeTrackedDeals(items, today);
      const header = [
        "## Tracked deals",
        "",
        `**Total:** ${summary.total} | **Due:** ${summary.due} | **Pending:** $${summary.pending_amount.toFixed(2)} | **Collected:** $${summary.collected_amount.toFixed(2)} | **Spent:** $${summary.spent_amount.toFixed(2)}`,
      ].join("\n");
      if (selected.length === 0) return textResult(`${header}\n\nNo tracked deals match status ${JSON.stringify(status)}.`);
      return textResult(`${header}\n\n${selected.map((item) => formatTrackedDeal(item, today)).join("\n\n")}`);
    },
  },
  {
    name: "update_tracked_deal",
    description: "Update a tracked deal's status, dates, expected value or notes. append_note adds a dated line to the notes.",
    personal: true,
    inputSchema: schema({
      id: { type: "string", description: "Tracked deal ID" },
      ...trackerFieldProperties,
      append_note: { type: "string", description: "Line appended to the notes, prefixed with today's date" },
    }, ["id"]),
    async handler(args, { env, now }) {
      const items = await readTrackedDeals(env);
      const index = items.findIndex((item) => item.id === args.id);
      if (index === -1) return textResult(`Tracked deal ${JSON.stringify(args.id)} was not found.`, true);
      const { id: _id, ...patch } = args;
      const updated = updateTrackedDeal(items[index], patch, now);
      if (!updated.ok) return textResult(`Invalid update: ${updated.error}`, true);
      const next = [...items];
      next[index] = updated.value;
      await writeTrackedDeals(env, next);
      return textResult(`Updated tracked deal:\n\n${formatTrackedDeal(updated.value, todayIso(now))}`);
    },
  },
  {
    name: "delete_tracked_deal",
    description: "Delete a tracked deal by ID.",
    personal: true,
    inputSchema: schema({ id: { type: "string", description: "Tracked deal ID" } }, ["id"]),
    async handler(args, { env }) {
      const items = await readTrackedDeals(env);
      const remaining = items.filter((item) => item.id !== args.id);
      if (remaining.length === items.length) return textResult(`Tracked deal ${JSON.stringify(args.id)} was not found.`, true);
      await writeTrackedDeals(env, remaining);
      return textResult(`Tracked deal ${JSON.stringify(args.id)} deleted.`);
    },
  },
  {
    name: "pin_deal",
    description: "Pin a deal to keep it highlighted at the top of barfd. Given a topic_id, title, dealer, score and links are filled from the cached deal.",
    personal: true,
    inputSchema: schema({
      topic_id: topicIdProperty,
      title: { type: "string", description: "Deal title; defaults to the cached deal title when topic_id is in the feed" },
      dealer: { type: "string", description: "Retailer" },
      thread_url: { type: "string", description: "RFD thread URL" },
      offer_url: { type: "string", description: "Direct offer URL" },
    }, ["topic_id"]),
    async handler(args, { env, now }) {
      const input: Record<string, unknown> = { ...args };
      const topics = await readTopics(env);
      const topic = findTopic(topics, args.topic_id);
      if (topic) {
        input.title ??= topic.title;
        input.dealer ??= topic.Offer?.dealer_name;
        input.thread_url ??= threadUrl(topic);
        if (input.offer_url === undefined && isHttpUrl(topic.Offer?.url)) input.offer_url = topic.Offer?.url;
        if (typeof topic.score === "number" && Number.isFinite(topic.score)) input.score = topic.score;
      } else if (input.title === undefined) {
        return textResult(`RFD deal ${JSON.stringify(String(args.topic_id))} is not cached; pass a title to pin it anyway.`, true);
      }

      const created = createPinnedDeal(input, now);
      if (!created.ok) return textResult(`Invalid pinned deal: ${created.error}`, true);
      const items = await readPinnedDeals(env);
      const existingIndex = items.findIndex((item) => item.topic_id === created.value.topic_id);
      if (existingIndex !== -1) {
        const updated: PinnedDeal = { ...created.value, pinned_at: items[existingIndex].pinned_at };
        const next = [...items];
        next[existingIndex] = updated;
        await writePinnedDeals(env, next);
        return textResult(`Updated pinned deal:\n\n${formatPinnedDeal(updated, topic, undefined, now)}`);
      }
      if (items.length >= MAX_PINNED_DEALS) {
        return textResult(`At most ${MAX_PINNED_DEALS} pinned deals can be stored. Unpin some first.`, true);
      }
      await writePinnedDeals(env, [...items, created.value]);
      return textResult(`Pinned deal:\n\n${formatPinnedDeal(created.value, topic, undefined, now)}`);
    },
  },
  {
    name: "list_pinned_deals",
    description: "List pinned deals, enriched with live score, replies, tags and freshness when still in the cached feed.",
    personal: true,
    inputSchema: schema({}),
    async handler(_args, { env, now }) {
      const [items, topics, enrichment] = await Promise.all([readPinnedDeals(env), readTopics(env), readEnrichment(env)]);
      if (items.length === 0) return textResult("No pinned deals. Use pin_deal to pin one.");
      const byId = new Map(topics.map((topic) => [String(topic.topic_id), topic]));
      const sorted = sortPinnedDeals(items);
      const liveCount = sorted.filter((item) => byId.has(item.topic_id)).length;
      const header = [
        "## Pinned deals",
        "",
        `**Total:** ${sorted.length} | **In live feed:** ${liveCount} | **Off-feed snapshots:** ${sorted.length - liveCount}`,
      ].join("\n");
      return textResult(`${header}\n\n${sorted.map((item) => formatPinnedDeal(item, byId.get(item.topic_id), enrichment, now)).join("\n\n")}`);
    },
  },
  {
    name: "unpin_deal",
    description: "Unpin a pinned deal by topic_id.",
    personal: true,
    inputSchema: schema({ topic_id: topicIdProperty }, ["topic_id"]),
    async handler(args, { env }) {
      const topicId = String(args.topic_id).trim();
      const items = await readPinnedDeals(env);
      const target = items.find((item) => item.topic_id === topicId);
      if (!target) return textResult(`Pinned deal ${JSON.stringify(topicId)} was not found.`, true);
      await writePinnedDeals(env, items.filter((item) => item.topic_id !== topicId));
      return textResult(`Unpinned deal ${JSON.stringify(topicId)} (${target.title}).`);
    },
  },
];

export const ALL_TOOLS: ToolDefinition<ToolContext>[] = [...PUBLIC_TOOLS, ...PERSONAL_TOOLS];
