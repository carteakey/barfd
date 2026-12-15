<script>
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

import { formatDealAge, formatDealExpiry, getDealStatus, getDiscussionBuzz, getVoteBreakdown } from "./dealMeta.js";
import { attachTags, TAG_FILTER_PREFIX, tagFilterTerm, visibleTags } from "./enrichment.js";
import { fetchJson, NOT_MODIFIED } from "./fetchJson.js";
import { getFilteredSortedTopics, parseFilterTerm } from "./filterTopics.js";
import { isHotDeal } from "./hotDeals.js";
import {
  loadUiPreferences,
  normalizeSyncToken,
  persistSyncToken,
  persistUiPreferences,
  SORT_METHOD_KEYS,
} from "./preferences.js";
import {
  DEFAULT_COLUMN_ORDER,
  DEFAULT_COLUMNS,
  TABLE_COLUMN_MAP,
  clampColumnWidth,
  isColumnAutoHidden,
  normalizeColumnOrder,
  reorderColumns,
} from "./tableColumns.js";
import { exportLocalStorageSettings, importLocalStorageSettings } from "./settingsTransfer.js";
import { archived, archiveDeal, unarchiveDeal, isArchived, clearArchived } from "./composables/useArchivedDeals.js";
import {
  clearPinned,
  isPinned,
  pinDeal,
  pinnedCount,
  pinnedDeals,
  pinnedIds,
  pinSyncError,
  pinSyncStatus,
  reloadPinnedDeals,
  syncPinnedDeals,
  unpinDeal,
} from "./composables/usePinnedDeals.js";
import { seen, markSeen, markUnseen, markAllSeen, clearSeen, reloadSeenDeals } from "./composables/useSeenDeals.js";
import {
  addTrackedDeal,
  deleteTrackedDeal,
  getTrackedByTopicId,
  isDealTracked,
  markTrackedReceived,
  reloadTrackedDeals,
  snoozeTrackedDeal,
  syncError,
  syncStatus,
  syncTrackedDeals,
  trackedDeals,
  trackedSummary,
  updateTrackedDeal,
} from "./composables/useTrackedDeals.js";
import ColumnsPopover from "./components/ColumnsPopover.vue";
import InfoOverlay from "./components/InfoOverlay.vue";
import MerchantSheet from "./components/MerchantSheet.vue";
import SettingsPanel from "./components/SettingsPanel.vue";
import TrackDealModal from "./components/TrackDealModal.vue";
import TrackerDrawer from "./components/TrackerDrawer.vue";

import "./theme.css";

dayjs.extend(utc);

const TOPICS_BATCH_SIZE = 100;
const INFINITE_SCROLL_THRESHOLD_PX = 600;
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const STALE_FEED_MS = 30 * 60 * 1000;
const RFD_ORIGIN = "https://forums.redflagdeals.com";

/** Keys that never fire while the user is typing or a modal owns the keyboard. */
function isEditableTarget(element) {
  if (!element) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName) || element.isContentEditable;
}

export default {
  components: {
    ColumnsPopover,
    InfoOverlay,
    MerchantSheet,
    SettingsPanel,
    TrackDealModal,
    TrackerDrawer,
  },

  setup() {
    return {
      seen,
      markSeen,
      markUnseen,
      markAllSeen,
      clearSeen,
      archived,
      archiveDeal,
      unarchiveDeal,
      isArchived,
      clearArchived,
      pinnedDeals,
      pinnedIds,
      pinnedCount,
      pinSyncStatus,
      pinSyncError,
      isPinned,
      trackedDeals,
      trackedSummary,
      syncStatus,
      syncError,
      isDealTracked,
    };
  },

  data() {
    const prefs = loadUiPreferences();
    return {
      filterInput: "",
      activeFilters: this.parseFiltersFromUrl(),
      sortMethod: "score",
      sortBySetByUser: false,
      topics: [],
      enrichment: null,
      activity: null,
      health: null,
      prefs,
      syncToken: prefs.syncToken,
      currentTheme: "auto",
      darkModeQuery: null,
      themeChangeHandler: null,
      isLoading: false,
      menuOpen: false,
      infoOverlayVisible: false,
      hideSeen: prefs.hideSeen,
      seenDropdownOpen: false,
      hideArchived: true,
      archivedDropdownOpen: false,
      columnsPopoverOpen: false,
      showPinnedOnly: false,
      showHotOnly: false,
      confirmingUnpinAll: false,
      visibleTopicCount: TOPICS_BATCH_SIZE,
      refreshIntervalId: null,
      clockIntervalId: null,
      now: Date.now(),
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1680,
      selectedTopicId: null,
      trackModalVisible: false,
      trackPrefill: null,
      trackerVisible: false,
      settingsVisible: false,
      settingsFocusToken: false,
      merchantSheetVisible: false,
      merchantSearch: "",
      notice: "",
      resizingColumn: null,
      liveColumnWidths: {},
      dragColumnKey: null,
      dragOverColumnKey: null,
    };
  },

  mounted() {
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("resize", this.handleResize);
    window.addEventListener("scroll", this.handleScroll, { passive: true });
    window.addEventListener("click", this.handleClickOutside);
    this.fetchDeals();
    this.refreshIntervalId = window.setInterval(() => this.fetchDeals(), REFRESH_INTERVAL_MS);
    this.clockIntervalId = window.setInterval(() => { this.now = Date.now(); }, 30 * 1000);
    this.initializeSortMethod();
    this.initializeTheme();
    this.setupThemeListener();
    if (this.syncToken) {
      syncTrackedDeals(this.syncToken);
      syncPinnedDeals(this.syncToken);
    }
  },

  beforeUnmount() {
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("resize", this.handleResize);
    window.removeEventListener("scroll", this.handleScroll);
    window.removeEventListener("click", this.handleClickOutside);
    this.finishColumnResize(false);
    if (this.refreshIntervalId) window.clearInterval(this.refreshIntervalId);
    if (this.clockIntervalId) window.clearInterval(this.clockIntervalId);
    clearTimeout(this.noticeTimer);
    if (this.darkModeQuery && this.themeChangeHandler) {
      this.darkModeQuery.removeEventListener("change", this.themeChangeHandler);
    }
  },

  watch: {
    activeFilters: {
      deep: true,
      handler() {
        this.resetVisibleTopics();
      },
    },

    sortMethod() {
      this.resetVisibleTopics();
    },

    hideSeen(val) {
      if (this.prefs.hideSeen !== val) this.savePrefs({ hideSeen: val });
      this.resetVisibleTopics();
    },

    hideArchived() {
      this.resetVisibleTopics();
    },

    showPinnedOnly() {
      this.confirmingUnpinAll = false;
      this.resetVisibleTopics();
    },

    showHotOnly() {
      this.resetVisibleTopics();
    },

    syncToken(token) {
      if (token) {
        syncTrackedDeals(token);
        syncPinnedDeals(token);
      }
    },
  },

  computed: {
    taggedTopics() {
      return attachTags(this.topics, this.enrichment);
    },

    activityTopics() {
      return this.activity?.topics && typeof this.activity.topics === "object" ? this.activity.topics : null;
    },

    hotTopicIds() {
      const ids = new Set();
      const activityMap = this.activityTopics;
      const now = this.now;
      for (const topic of this.topics) {
        const id = String(topic.topic_id);
        if (getDiscussionBuzz(topic, activityMap?.[id] ?? null, now).isHot) ids.add(id);
      }
      return ids;
    },

    hotCount() {
      return this.hotTopicIds.size;
    },

    liveTopicIds() {
      return new Set(this.topics.map((topic) => String(topic.topic_id)));
    },

    /** Pinned deals that have rolled off /topics.json, kept browsable from their saved snapshot. */
    offFeedPinnedTopics() {
      const live = this.liveTopicIds;
      const snapshots = [];
      for (const pin of this.pinnedDeals) {
        if (live.has(pin.topic_id)) continue;
        snapshots.push({
          topic_id: pin.topic_id,
          title: pin.title,
          score: pin.score ?? null,
          total_replies: null,
          total_views: null,
          post_time: "",
          last_post_time: "",
          Offer: {
            dealer_name: pin.dealer || "",
            url: pin.offer_url || "",
          },
          _pinnedOffFeed: true,
          _threadUrl: pin.thread_url || "",
          _pinnedAt: pin.pinned_at,
        });
      }
      return attachTags(snapshots, this.enrichment);
    },

    totalAvailableCount() {
      return this.topics.length + this.offFeedPinnedTopics.length;
    },

    hiddenMerchantKeys() {
      return new Set(this.prefs.hiddenMerchants.map((name) => name.toLowerCase()));
    },

    /** `#tag` terms match tags only; every other term matches title and dealer. */
    splitFilters() {
      const tags = [];
      const text = [];
      for (const term of this.activeFilters) {
        if (term.startsWith(TAG_FILTER_PREFIX) && term.length > TAG_FILTER_PREFIX.length) {
          tags.push(term.slice(TAG_FILTER_PREFIX.length).toLowerCase());
        } else {
          text.push(term);
        }
      }
      return { tags, text };
    },

    filteredTopics() {
      const { tags, text } = this.splitFilters;
      const combined = this.offFeedPinnedTopics.length
        ? [...this.taggedTopics, ...this.offFeedPinnedTopics]
        : this.taggedTopics;
      const base = getFilteredSortedTopics(combined, text, this.sortMethod, {
        activityTopics: this.activityTopics,
        now: this.now,
      });
      // Read reactive collections so Vue tracks them.
      const pinnedSet = this.pinnedIds;
      const hotSet = this.hotTopicIds;
      const seenMap = this.seen;
      const archivedMap = this.archived;
      const hiddenMerchants = this.hiddenMerchantKeys;

      const pinnedLive = [];
      const pinnedOffFeed = [];
      const unpinned = [];

      for (const topic of base) {
        const id = String(topic.topic_id);
        const topicPinned = pinnedSet.has(id);
        if (this.showPinnedOnly && !topicPinned) continue;
        if (this.showHotOnly && !hotSet.has(id)) continue;
        // Pinned deals survive "Hide seen", "Hide archived", and hidden merchants.
        if (!topicPinned && this.hideSeen && seenMap.has(id)) continue;
        if (!topicPinned && this.hideArchived && archivedMap.has(id)) continue;
        const dealer = topic.Offer?.dealer_name?.trim().toLowerCase();
        if (!topicPinned && dealer && hiddenMerchants.has(dealer)) continue;
        if (tags.length) {
          const topicTags = topic.tags.map((tag) => tag.toLowerCase());
          if (!tags.every((tag) => topicTags.includes(tag))) continue;
        }
        if (topicPinned) {
          if (topic._pinnedOffFeed) pinnedOffFeed.push(topic);
          else pinnedLive.push(topic);
        } else {
          unpinned.push(topic);
        }
      }

      if (pinnedOffFeed.length > 1) {
        pinnedOffFeed.sort((a, b) => (b._pinnedAt || "").localeCompare(a._pinnedAt || ""));
      }
      return [...pinnedLive, ...pinnedOffFeed, ...unpinned];
    },

    displayedTopics() {
      return this.filteredTopics.slice(0, this.visibleTopicCount);
    },

    lastPinnedDisplayedId() {
      let last = null;
      let hasUnpinned = false;
      const pinnedSet = this.pinnedIds;
      for (const topic of this.displayedTopics) {
        const id = String(topic.topic_id);
        if (pinnedSet.has(id)) last = id;
        else hasUnpinned = true;
      }
      return hasUnpinned ? last : null;
    },

    hasMoreDisplayedTopics() {
      return this.visibleTopicCount < this.filteredTopics.length;
    },

    topicsById() {
      const map = {};
      for (const topic of this.topics) map[String(topic.topic_id)] = topic;
      return map;
    },

    isRegexError() {
      return parseFilterTerm(this.filterInput).isRegexError;
    },

    containerClass() {
      return `layout-${this.prefs.layoutWidth}`;
    },

    columns() {
      return this.prefs.columns;
    },

    hasAnyTags() {
      return this.taggedTopics.some((t) => Array.isArray(t.tags) && t.tags.length > 0);
    },

    showTagsColumn() {
      return Boolean(this.columns.tags) && this.hasAnyTags;
    },

    columnOrder() {
      return normalizeColumnOrder(this.prefs.columnOrder);
    },

    pinnedColumns() {
      return Array.isArray(this.prefs.pinnedColumns) ? this.prefs.pinnedColumns : [];
    },

    effectiveColumnWidths() {
      return { ...this.prefs.columnWidths, ...this.liveColumnWidths };
    },

    renderedColumns() {
      return this.columnOrder
        .map((key) => TABLE_COLUMN_MAP[key])
        .filter((col) => {
          if (!col) return false;
          if (col.key === "tags") return this.showTagsColumn;
          if (col.hideable && this.columns[col.key] === false) return false;
          return true;
        });
    },

    tableClasses() {
      const classes = {
        "deal-table--resizing": Boolean(this.resizingColumn),
      };
      for (const key of this.pinnedColumns) {
        classes[`deal-table--pin-${key.replace(/_/g, "-")}`] = true;
      }
      return classes;
    },

    tableStyle() {
      let minWidth = 0;
      for (const col of this.renderedColumns) {
        if (isColumnAutoHidden(col.key, this.viewportWidth, this.pinnedColumns)) continue;
        const custom = this.effectiveColumnWidths[col.key];
        if (col.key === "title") {
          minWidth += custom ?? col.minWidth;
        } else {
          minWidth += custom ?? col.defaultWidth;
        }
      }
      return minWidth > 0 ? { minWidth: `${minWidth}px` } : {};
    },

    combinedSyncStatus() {
      if (this.pinSyncStatus === "error" || this.syncStatus === "error") return "error";
      if (this.pinSyncStatus === "syncing" || this.syncStatus === "syncing") return "syncing";
      if (this.pinSyncStatus === "synced" || this.syncStatus === "synced") return "synced";
      return "local";
    },

    combinedSyncError() {
      if (this.pinSyncStatus === "error" && this.pinSyncError) return this.pinSyncError;
      if (this.syncStatus === "error" && this.syncError) return this.syncError;
      return "";
    },

    isSyncTokenRejected() {
      return Boolean(this.combinedSyncError) && /rejected/i.test(this.combinedSyncError);
    },

    feedUpdatedAt() {
      const time = Date.parse(this.health?.completed_at || "");
      return Number.isFinite(time) ? time : null;
    },

    feedUpdatedLabel() {
      if (this.feedUpdatedAt === null) return "";
      const minutes = Math.max(0, Math.floor((this.now - this.feedUpdatedAt) / 60000));
      if (minutes < 1) return "Updated just now";
      if (minutes < 60) return `Updated ${minutes}m ago`;
      const hours = Math.floor(minutes / 60);
      if (hours < 48) return `Updated ${hours}h ago`;
      return `Updated ${Math.floor(hours / 24)}d ago`;
    },

    feedStatusClass() {
      if (this.health?.ok === false) return "feed-status--error";
      if (this.feedUpdatedAt !== null && this.now - this.feedUpdatedAt > STALE_FEED_MS) return "feed-status--stale";
      return "feed-status--fresh";
    },

    feedStatusTitle() {
      if (this.health?.ok === false) {
        return this.health.error ? `Last refresh failed: ${this.health.error}` : "The last feed refresh failed.";
      }
      return this.feedUpdatedAt === null ? "" : `Feed refreshed ${new Date(this.feedUpdatedAt).toLocaleString()}`;
    },

    merchantCounts() {
      const counts = new Map();
      for (const topic of this.topics) {
        const name = topic.Offer?.dealer_name?.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        const entry = counts.get(key) || { key, name, count: 0 };
        entry.count += 1;
        counts.set(key, entry);
      }
      return counts;
    },

    merchantHiddenOptions() {
      const search = this.merchantSearch.trim().toLowerCase();
      return this.prefs.hiddenMerchants
        .filter((name) => !search || name.toLowerCase().includes(search))
        .map((name) => ({
          key: name.toLowerCase(),
          name,
          count: this.merchantCounts.get(name.toLowerCase())?.count ?? null,
        }));
    },

    merchantVisibleOptions() {
      const search = this.merchantSearch.trim().toLowerCase();
      return [...this.merchantCounts.values()]
        .filter((entry) => !this.hiddenMerchantKeys.has(entry.key))
        .filter((entry) => !search || entry.key.includes(search))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    },

    themeIcon() {
      const icons = { auto: "brightness_auto", dark: "dark_mode", light: "light_mode" };
      return icons[this.currentTheme];
    },

    themeTitle() {
      const titles = {
        auto: "Theme: Auto (click for Light)",
        light: "Theme: Light (click for Dark)",
        dark: "Theme: Dark (click for Auto)",
      };
      return titles[this.currentTheme];
    },

    trackerButtonLabel() {
      const due = this.trackedSummary.dueCount;
      return due ? `My deals (${due} due)` : "My deals & follow-ups";
    },

    trackTargetIsPinned() {
      return Boolean(this.trackPrefill?.topic_id && !this.trackPrefill?.id && this.isPinned(this.trackPrefill.topic_id));
    },

    pinnedButtonLabel() {
      if (this.showPinnedOnly) return "Show all deals";
      return this.pinnedCount > 0
        ? `Show pinned deals only (${this.pinnedCount} pinned)`
        : "Show pinned deals only";
    },

    sortOptions() {
      return [
        { key: "score", label: "Score", icon: "trending_up" },
        { key: "buzzing", label: "Buzzing", icon: "local_fire_department" },
        { key: "post_time", label: "Last Reply", icon: "schedule" },
        { key: "thread_start", label: "Thread Start", icon: "event" },
        { key: "replies", label: "Replies", icon: "chat" },
        { key: "views", label: "Views", icon: "visibility" },
        { key: "title", label: "Title", icon: "sort_by_alpha" },
        { key: "dealer", label: "Dealer", icon: "storefront" },
      ];
    },
  },

  methods: {
    formatDate(dateString) {
      if (!dateString) return "—";
      const parsed = dayjs(String(dateString));
      return parsed.isValid() ? parsed.format("YYYY-MM-DD hh:mm A") : "—";
    },

    formatTableDate(dateString) {
      if (!dateString) return "—";
      const parsed = dayjs(String(dateString));
      return parsed.isValid() ? parsed.format("MM-DD HH:mm") : "—";
    },

    formatCount(value) {
      if (value == null) return "—";
      return Number(value).toLocaleString("en-CA");
    },

    formatDealAge,
    getVoteBreakdown,
    visibleTags,

    dealExpiry(topic) {
      return formatDealExpiry(topic.Offer?.expires_at, this.now);
    },

    freshnessStatus(topic) {
      return getDealStatus(topic, this.activityTopics?.[String(topic.topic_id)] ?? null, this.now);
    },

    threadUrl(topic) {
      if (topic._threadUrl) return topic._threadUrl;
      if (topic.web_path) return `${RFD_ORIGIN}${topic.web_path}`;
      return `${RFD_ORIGIN}/viewtopic.php?t=${topic.topic_id}`;
    },

    isHotDeal(topic) {
      return isHotDeal(topic);
    },

    highlightText(text) {
      // Always escape HTML entities first to prevent XSS from external API data
      const escapeHtml = (s) => (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      let result = escapeHtml(text);

      const terms = this.splitFilters.text;
      if (!terms.length) return result;

      for (const filter of terms) {
        const { regex, literal, isRegexError } = parseFilterTerm(filter);
        if (regex && !isRegexError) {
          const globalRegex = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g");
          result = result.replace(globalRegex, (match) => `<mark>${match}</mark>`);
        } else {
          // Plain literal: escape the filter term too so e.g. "H&M" matches "H&amp;M" in escaped text
          const escapedLiteral = escapeHtml(literal);
          const lowerText = result.toLowerCase();
          const lowerFilter = escapedLiteral.toLowerCase();
          if (lowerFilter && lowerText.includes(lowerFilter)) {
            const escapedForRegex = escapedLiteral.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const substringRegex = new RegExp(escapedForRegex, "ig");
            result = result.replace(substringRegex, (match) => `<mark>${match}</mark>`);
          }
        }
      }
      return result;
    },

    // ── Preferences ────────────────────────────────────────────────────

    /** Merges a patch into the UI preferences and persists it. The token is stored separately. */
    savePrefs(patch) {
      const next = { ...this.prefs, ...patch };
      delete next.syncToken;
      persistUiPreferences(next);
      this.prefs = loadUiPreferences();
    },

    updatePreferences(next) {
      this.savePrefs(next);
    },

    updateSyncToken(token) {
      const value = normalizeSyncToken(token);
      persistSyncToken(value);
      this.syncToken = value;
      if (!value) {
        syncStatus.value = "local";
        syncError.value = "";
        pinSyncStatus.value = "local";
        pinSyncError.value = "";
      }
    },

    // ── Table columns (select, reorder, resize) ───────────────────────

    colClass(col) {
      const baseMap = {
        score: "deal-table__col-score",
        title: "deal-table__col-title",
        dealer: "deal-table__col-dealer",
        tags: "deal-table__col-tags",
        votes: "deal-table__col-votes",
        replies: "deal-table__col-number",
        views: "deal-table__col-number",
        posted: "deal-table__col-date",
        last_reply: "deal-table__col-date",
        expires: "deal-table__col-expires",
        status: "deal-table__col-status",
        age: "deal-table__col-age",
        links: "deal-table__col-links",
      };
      return [baseMap[col.key], col.responsiveClass].filter(Boolean);
    },

    colStyle(col) {
      const custom = this.effectiveColumnWidths[col.key];
      if (col.key === "title") {
        return custom ? { width: `${custom}px` } : {};
      }
      return { width: `${custom ?? col.defaultWidth}px` };
    },

    thClass(col) {
      return [
        col.align === "right" ? "deal-table__number" : "",
        col.key === "links" ? "deal-table__links" : "",
        col.responsiveClass || "",
        this.dragColumnKey === col.key ? "deal-table__th--dragging" : "",
        this.dragOverColumnKey === col.key ? "deal-table__th--drag-over" : "",
        this.resizingColumn?.key === col.key ? "deal-table__th--resizing" : "",
      ].filter(Boolean);
    },

    toggleColumnsPopover() {
      this.columnsPopoverOpen = !this.columnsPopoverOpen;
    },

    updateColumnVisibility({ key, enabled }) {
      const col = TABLE_COLUMN_MAP[key];
      if (!col || !col.hideable) return;
      const nextColumns = { ...this.columns, [key]: enabled };
      let nextPinned = this.pinnedColumns.filter((k) => k !== key);
      if (enabled && col.responsiveMaxWidth != null && this.viewportWidth <= col.responsiveMaxWidth) {
        nextPinned = [...nextPinned, key];
      }
      this.savePrefs({ columns: nextColumns, pinnedColumns: nextPinned });
    },

    updateColumnOrder(order) {
      this.savePrefs({ columnOrder: normalizeColumnOrder(order) });
    },

    resetTableColumns() {
      this.liveColumnWidths = {};
      this.savePrefs({
        columns: { ...DEFAULT_COLUMNS },
        columnOrder: [...DEFAULT_COLUMN_ORDER],
        columnWidths: {},
        pinnedColumns: [],
      });
    },

    startColumnResize(col, event) {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const th = event.currentTarget?.closest?.("th");
      const measured = th?.getBoundingClientRect?.().width;
      const fallback = this.effectiveColumnWidths[col.key] ?? col.defaultWidth;
      const startWidth = Math.round(measured > 0 ? measured : fallback);
      this.resizingColumn = {
        key: col.key,
        startX: event.clientX,
        startWidth,
        currentWidth: startWidth,
      };
      event.currentTarget?.setPointerCapture?.(event.pointerId);
      window.addEventListener("pointermove", this.onColumnResizeMove);
      window.addEventListener("pointerup", this.onColumnResizeEnd);
      window.addEventListener("pointercancel", this.onColumnResizeEnd);
    },

    onColumnResizeMove(event) {
      if (!this.resizingColumn) return;
      const { key, startX, startWidth } = this.resizingColumn;
      const nextWidth = clampColumnWidth(key, startWidth + (event.clientX - startX));
      if (nextWidth === null) return;
      this.resizingColumn.currentWidth = nextWidth;
      this.liveColumnWidths = { ...this.liveColumnWidths, [key]: nextWidth };
    },

    onColumnResizeEnd() {
      this.finishColumnResize(true);
    },

    finishColumnResize(commit) {
      window.removeEventListener("pointermove", this.onColumnResizeMove);
      window.removeEventListener("pointerup", this.onColumnResizeEnd);
      window.removeEventListener("pointercancel", this.onColumnResizeEnd);
      if (!this.resizingColumn) return;
      const { key, currentWidth } = this.resizingColumn;
      this.resizingColumn = null;
      this.liveColumnWidths = {};
      if (commit && Number.isFinite(currentWidth)) {
        const nextWidths = { ...this.prefs.columnWidths, [key]: currentWidth };
        this.savePrefs({ columnWidths: nextWidths });
      }
    },

    resetColumnWidth(key) {
      const nextWidths = { ...this.prefs.columnWidths };
      if (!Object.prototype.hasOwnProperty.call(nextWidths, key)) return;
      delete nextWidths[key];
      this.savePrefs({ columnWidths: nextWidths });
    },

    onHeaderDragStart(col, event) {
      if (this.resizingColumn || event.target?.closest?.(".col-resize-handle")) {
        event.preventDefault();
        return;
      }
      this.dragColumnKey = col.key;
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", col.key);
      }
    },

    onHeaderDragOver(col, event) {
      if (!this.dragColumnKey || this.dragColumnKey === col.key) return;
      event.preventDefault();
      this.dragOverColumnKey = col.key;
    },

    onHeaderDrop(col, event) {
      event.preventDefault();
      const sourceKey = this.dragColumnKey || event.dataTransfer?.getData("text/plain");
      this.dragColumnKey = null;
      this.dragOverColumnKey = null;
      if (!sourceKey || sourceKey === col.key) return;
      this.updateColumnOrder(reorderColumns(this.columnOrder, sourceKey, col.key));
    },

    onHeaderDragEnd() {
      this.dragColumnKey = null;
      this.dragOverColumnKey = null;
    },

    // ── Theme ─────────────────────────────────────────────────────────

    initializeTheme() {
      this.currentTheme = this.prefs.theme;
      this.applyTheme(this.prefs.theme, true);
    },

    setupThemeListener() {
      this.darkModeQuery = window.matchMedia("(prefers-color-scheme: dark)");
      this.themeChangeHandler = (e) => {
        if (this.currentTheme === "auto") {
          this.applyThemeActual(e.matches ? "dark" : "light");
        }
      };
      this.darkModeQuery.addEventListener("change", this.themeChangeHandler);
    },

    applyTheme(theme, skipSave = false) {
      this.currentTheme = theme;
      if (!skipSave) this.savePrefs({ theme });

      let actualTheme = theme;
      if (theme === "auto") {
        actualTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      }
      this.applyThemeActual(actualTheme);
    },

    applyThemeActual(theme) {
      document.documentElement.setAttribute("data-bs-theme", theme);
      document.documentElement.classList.toggle("dark-theme", theme === "dark");
      document.documentElement.classList.toggle("light-theme", theme === "light");
    },

    toggleTheme() {
      const cycle = { auto: "light", light: "dark", dark: "auto" };
      this.applyTheme(cycle[this.currentTheme]);
    },

    // ── Scrolling ─────────────────────────────────────────────────────

    handleResize() {
      this.viewportWidth = window.innerWidth;
      this.loadMoreTopicsIfNearBottom();
    },

    handleScroll() {
      this.loadMoreTopicsIfNearBottom();
    },

    resetVisibleTopics() {
      this.visibleTopicCount = TOPICS_BATCH_SIZE;
      this.$nextTick(() => this.loadMoreTopicsIfNearBottom());
    },

    loadMoreTopicsIfNearBottom() {
      if (!this.hasMoreDisplayedTopics) return;
      const scrollBottom = window.innerHeight + window.scrollY;
      const pageBottom = document.documentElement.offsetHeight;
      if (pageBottom - scrollBottom <= INFINITE_SCROLL_THRESHOLD_PX) {
        this.visibleTopicCount += TOPICS_BATCH_SIZE;
      }
    },

    // ── Keyboard ──────────────────────────────────────────────────────

    anyDialogOpen() {
      return this.trackModalVisible || this.trackerVisible || this.settingsVisible
        || Boolean(document.querySelector("dialog[open]"));
    },

    handleKeyDown(event) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      // Native <dialog>s handle their own Escape and focus.
      if (this.anyDialogOpen()) return;

      if (event.key === "Escape") {
        if (this.infoOverlayVisible) this.infoOverlayVisible = false;
        else if (this.merchantSheetVisible) this.closeMerchantSheet();
        else if (this.menuOpen || this.seenDropdownOpen || this.archivedDropdownOpen || this.columnsPopoverOpen) {
          this.menuOpen = false;
          this.seenDropdownOpen = false;
          this.archivedDropdownOpen = false;
          this.columnsPopoverOpen = false;
        } else if (this.selectedTopicId !== null) this.selectedTopicId = null;
        else return;
        event.preventDefault();
        return;
      }

      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      if (this.merchantSheetVisible) return;

      if (event.key === "?") {
        event.preventDefault();
        this.toggleInfoOverlay();
        return;
      }
      if (this.infoOverlayVisible) return;

      const actions = {
        "/": () => this.$refs.filterInput?.focus(),
        j: () => this.moveSelection(1),
        k: () => this.moveSelection(-1),
        o: () => this.openSelected(),
        Enter: () => this.openSelected(),
        p: () => this.pinSelected(),
        P: () => this.togglePinnedOnly(),
        t: () => this.trackSelected(),
        a: () => this.archiveSelected(),
        b: () => this.openTracker(),
        r: () => this.fetchDeals(),
        s: () => this.cycleSort(),
        h: () => { this.hideSeen = !this.hideSeen; },
        m: () => this.handleMarkAllSeen(),
      };
      const action = actions[event.key];
      if (!action) return;
      // Enter on a focused link or button keeps its native behaviour.
      if (event.key === "Enter" && event.target?.closest?.("a, button")) return;
      event.preventDefault();
      action();
    },

    selectedTopic() {
      if (this.selectedTopicId === null) return null;
      return this.displayedTopics.find((topic) => String(topic.topic_id) === this.selectedTopicId) ?? null;
    },

    moveSelection(step) {
      const list = this.displayedTopics;
      if (!list.length) return;
      const current = list.findIndex((topic) => String(topic.topic_id) === this.selectedTopicId);
      let next;
      if (current === -1) next = step > 0 ? 0 : list.length - 1;
      else next = Math.min(Math.max(current + step, 0), list.length - 1);
      if (next === list.length - 1 && this.hasMoreDisplayedTopics) this.visibleTopicCount += TOPICS_BATCH_SIZE;
      this.selectedTopicId = String(list[next].topic_id);
      this.$nextTick(() => this.scrollSelectedIntoView());
    },

    scrollSelectedIntoView() {
      const candidates = document.querySelectorAll(`[data-topic-id="${this.selectedTopicId}"]`);
      // The table row and the mobile card both exist; scroll whichever is rendered.
      const visible = [...candidates].find((el) => el.getClientRects().length > 0) ?? candidates[0];
      visible?.scrollIntoView?.({ block: "nearest" });
    },

    openSelected() {
      const topic = this.selectedTopic();
      if (!topic) return;
      this.markSeen(topic.topic_id);
      window.open(this.threadUrl(topic), "_blank", "noopener");
    },

    pinSelected() {
      const topic = this.selectedTopic();
      if (topic) this.togglePin(topic);
    },

    trackSelected() {
      const topic = this.selectedTopic();
      if (topic) this.openTrackModal(topic);
    },

    archiveSelected() {
      const topic = this.selectedTopic();
      if (topic) this.toggleArchive(topic);
    },

    cycleSort() {
      const keys = this.sortOptions.map((option) => option.key);
      const index = keys.indexOf(this.sortMethod);
      this.setSortMethod(keys[(index + 1) % keys.length]);
    },

    // ── Filters & URL ─────────────────────────────────────────────────

    parseFiltersFromUrl() {
      const searchParam = new URLSearchParams(window.location.search).get("filters");
      if (searchParam) {
        try {
          const parsed = JSON.parse(searchParam);
          return Array.isArray(parsed) ? parsed.filter((term) => typeof term === "string") : [];
        } catch {
          return [];
        }
      }
      const hash = window.location.hash || "";
      const match = hash.match(/filters=([^&]*)/);
      if (match && match[1]) {
        try {
          const parsed = JSON.parse(decodeURIComponent(match[1]));
          return Array.isArray(parsed) ? parsed.filter((term) => typeof term === "string") : [];
        } catch {
          return [];
        }
      }
      const legacyMatch = hash.match(/filter=([^&]*)/);
      if (legacyMatch && legacyMatch[1]) {
        const decoded = decodeURIComponent(legacyMatch[1]);
        return decoded ? [decoded] : [];
      }
      return [];
    },

    updateUrl() {
      const params = new URLSearchParams();
      if (this.activeFilters.length > 0) params.set("filters", JSON.stringify(this.activeFilters));
      if (this.sortBySetByUser) params.set("sort", this.sortMethod);
      const query = params.toString();
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    },

    addFilter(term) {
      const trimmed = term.trim();
      if (!trimmed || this.activeFilters.includes(trimmed)) return false;
      this.activeFilters.push(trimmed);
      this.updateUrl();
      return true;
    },

    applyFilter() {
      if (this.addFilter(this.filterInput)) {
        this.filterInput = "";
        this.$refs.filterInput?.blur();
      }
    },

    clearFilter(index) {
      this.activeFilters.splice(index, 1);
      this.updateUrl();
    },

    clearAllFilters() {
      this.activeFilters = [];
      this.filterInput = "";
      this.updateUrl();
    },

    filterByDealer(dealerName) {
      this.addFilter(dealerName);
      this.filterInput = "";
      this.$nextTick(() => {
        const input = this.$refs.filterInput;
        if (input) {
          input.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          input.focus();
        }
      });
    },

    isTagActive(tag) {
      return this.activeFilters.includes(tagFilterTerm(tag));
    },

    toggleTagFilter(tag) {
      const term = tagFilterTerm(tag);
      const index = this.activeFilters.indexOf(term);
      if (index === -1) this.addFilter(term);
      else this.clearFilter(index);
    },

    // ── Data ──────────────────────────────────────────────────────────

    async fetchDeals() {
      this.isLoading = true;
      const minLoadingTime = new Promise((resolve) => setTimeout(resolve, 500));
      this.fetchHealth();
      this.fetchEnrichment();
      this.fetchActivity();
      try {
        const [result] = await Promise.all([fetchJson("/topics.json"), minLoadingTime]);
        if (result !== NOT_MODIFIED) {
          this.topics = Array.isArray(result.data) ? result.data : [];
          this.resetVisibleTopics();
        }
      } catch (err) {
        console.error("Failed to fetch deals:", err);
      } finally {
        this.isLoading = false;
      }
    },

    async fetchEnrichment() {
      try {
        const result = await fetchJson("/enrichment.json");
        if (result !== NOT_MODIFIED && result.data && typeof result.data === "object") {
          this.enrichment = result.data;
        }
      } catch {
        // Tags are optional; the list works without them.
      }
    },

    async fetchActivity() {
      try {
        const result = await fetchJson("/activity.json");
        if (result !== NOT_MODIFIED && result.data && typeof result.data === "object") {
          this.activity = result.data;
        }
      } catch {
        // Reply velocity deltas are optional; heuristic fallback handles missing /activity.json.
      }
    },

    async fetchHealth() {
      try {
        const result = await fetchJson("/health.json");
        if (result !== NOT_MODIFIED && result.data && typeof result.data === "object") {
          this.health = result.data;
        }
      } catch {
        // Missing or failing /health.json only hides the "Updated" label.
      } finally {
        this.now = Date.now();
      }
    },

    initializeSortMethod() {
      const urlSort = new URLSearchParams(window.location.search).get("sort");
      if (urlSort && SORT_METHOD_KEYS.includes(urlSort)) {
        this.sortMethod = urlSort;
        this.sortBySetByUser = true;
      } else {
        this.sortMethod = this.prefs.sortMethod;
      }
    },

    setSortMethod(method) {
      if (!SORT_METHOD_KEYS.includes(method)) return;
      this.sortMethod = method;
      this.sortBySetByUser = true;
      this.savePrefs({ sortMethod: method });
      this.updateUrl();
    },

    sortIndicator(key) {
      if (this.sortMethod !== key) return "";
      return ["title", "dealer"].includes(key) ? "↑" : "↓";
    },

    sortAriaSort(key) {
      if (this.sortMethod !== key) return "none";
      return ["title", "dealer"].includes(key) ? "ascending" : "descending";
    },

    // ── Menus ─────────────────────────────────────────────────────────

    toggleSeenDropdown() {
      this.seenDropdownOpen = !this.seenDropdownOpen;
    },

    toggleArchivedDropdown() {
      this.archivedDropdownOpen = !this.archivedDropdownOpen;
    },

    toggleMenu() {
      this.menuOpen = !this.menuOpen;
    },

    closeMenu() {
      this.menuOpen = false;
    },

    handleMenuAction(action) {
      action();
      this.closeMenu();
    },

    handleClickOutside(event) {
      if (this.menuOpen && !event.target.closest(".mobile-menu-wrapper")) this.closeMenu();
      if (this.seenDropdownOpen && !event.target.closest(".seen-dropdown-wrapper")) this.seenDropdownOpen = false;
      if (this.archivedDropdownOpen && !event.target.closest(".archived-dropdown-wrapper")) this.archivedDropdownOpen = false;
      if (this.columnsPopoverOpen && !event.target.closest(".columns-popover-wrapper")) this.columnsPopoverOpen = false;
      if (this.confirmingUnpinAll && !event.target.closest(".feed-status-bar__action--unpin")) this.confirmingUnpinAll = false;
    },

    toggleInfoOverlay() {
      this.infoOverlayVisible = !this.infoOverlayVisible;
    },

    // ── Seen & archive ────────────────────────────────────────────────

    onDealClick(topic, event) {
      if (event && !event.target?.closest?.("a")) return;
      this.markSeen(topic.topic_id);
    },

    safeOfferUrl(topic) {
      const raw = topic?.Offer?.url;
      if (typeof raw !== "string" || !raw.trim()) return "";
      try {
        const parsed = new URL(raw);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? raw : "";
      } catch {
        return "";
      }
    },

    handleMarkAllSeen() {
      this.markAllSeen(this.displayedTopics);
    },

    handleClearSeen() {
      this.clearSeen();
    },

    toggleArchive(topic) {
      if (this.isArchived(topic.topic_id)) {
        this.unarchiveDeal(topic.topic_id);
      } else {
        if (this.isPinned(topic.topic_id)) unpinDeal(topic.topic_id);
        this.archiveDeal(topic.topic_id);
      }
    },

    handleClearArchived() {
      this.clearArchived();
    },

    // ── Pins ──────────────────────────────────────────────────────────

    togglePin(topic) {
      const id = String(topic.topic_id);
      if (this.isPinned(id)) {
        unpinDeal(id);
        return;
      }
      if (this.isArchived(id)) this.unarchiveDeal(id);
      const score = topic.score != null && Number.isFinite(Number(topic.score)) ? Number(topic.score) : undefined;
      pinDeal({
        topic_id: id,
        title: topic.title,
        dealer: topic.Offer?.dealer_name || "",
        thread_url: this.threadUrl(topic),
        offer_url: this.safeOfferUrl(topic),
        score,
      });
    },

    togglePinnedOnly() {
      this.showPinnedOnly = !this.showPinnedOnly;
    },

    requestClearPinned() {
      if (this.confirmingUnpinAll) {
        this.handleClearPinned();
      } else {
        this.confirmingUnpinAll = true;
      }
    },

    handleClearPinned() {
      if (!clearPinned()) return;
      this.confirmingUnpinAll = false;
      this.showNotice("Unpinned all deals.");
    },

    // ── Tracker ───────────────────────────────────────────────────────

    openTrackModal(topic) {
      const existing = getTrackedByTopicId(topic.topic_id);
      this.trackPrefill = existing ?? {
        topic_id: String(topic.topic_id),
        title: topic.title,
        dealer: topic.Offer?.dealer_name || "",
        thread_url: this.threadUrl(topic),
        offer_url: this.safeOfferUrl(topic),
      };
      this.trackModalVisible = true;
    },

    openManualTrack(defaultMode = "used") {
      this.trackPrefill = typeof defaultMode === "string" ? { defaultMode } : null;
      this.trackModalVisible = true;
    },

    editTracked(item) {
      this.trackPrefill = { ...item };
      this.trackModalVisible = true;
    },

    closeTrackModal() {
      this.trackModalVisible = false;
      this.trackPrefill = null;
    },

    saveTracked(payload) {
      const { archiveAfterSave, ...dealPayload } = payload;
      const isNew = !dealPayload.id;
      const result = isNew ? addTrackedDeal(dealPayload) : updateTrackedDeal(dealPayload.id, dealPayload);
      if (result.error) {
        this.showNotice(`Could not save: ${result.error}`);
        return;
      }
      let archivedNow = false;
      if (isNew && typeof archiveAfterSave === "boolean") {
        if (this.prefs.archiveOnTrack !== archiveAfterSave) {
          this.savePrefs({ archiveOnTrack: archiveAfterSave });
        }
        if (archiveAfterSave && dealPayload.topic_id) {
          if (this.isPinned(dealPayload.topic_id)) unpinDeal(dealPayload.topic_id);
          this.archiveDeal(dealPayload.topic_id);
          archivedNow = true;
        }
      }
      this.closeTrackModal();
      if (!isNew) {
        this.showNotice("Deal updated.");
      } else if (dealPayload.status === "used") {
        this.showNotice(archivedNow ? "Deal logged & archived." : "Deal logged.");
      } else {
        this.showNotice(archivedNow ? "Follow-up tracked & archived." : "Deal tracked for follow-up.");
      }
    },

    openTracker() {
      this.trackerVisible = true;
    },

    markReceived(id) {
      markTrackedReceived(id);
    },

    snoozeTracked(id, days) {
      snoozeTrackedDeal(id, days);
    },

    deleteTracked(id) {
      deleteTrackedDeal(id);
    },

    syncNow() {
      if (!this.syncToken) {
        this.showNotice("Add a personal token in Settings to sync your pins and tracker across devices.");
        return;
      }
      syncTrackedDeals(this.syncToken);
      syncPinnedDeals(this.syncToken);
    },

    // ── Settings & merchants ──────────────────────────────────────────

    openSettings(options = {}) {
      this.settingsFocusToken = Boolean(options?.focusToken);
      this.settingsVisible = true;
    },

    closeSettings() {
      this.settingsVisible = false;
      this.settingsFocusToken = false;
    },

    clearRejectedToken() {
      this.updateSyncToken("");
      this.showNotice("Sync token cleared (local-only mode).");
    },

    openMerchantSheetFromSettings() {
      this.settingsVisible = false;
      this.openMerchantSheet();
    },

    openMerchantSheet() {
      this.merchantSearch = "";
      this.merchantSheetVisible = true;
    },

    closeMerchantSheet() {
      this.merchantSheetVisible = false;
    },

    hideMerchant(name) {
      this.savePrefs({ hiddenMerchants: [...this.prefs.hiddenMerchants, name] });
    },

    unhideMerchant(name) {
      const key = name.toLowerCase();
      this.savePrefs({ hiddenMerchants: this.prefs.hiddenMerchants.filter((item) => item.toLowerCase() !== key) });
    },

    clearHiddenMerchants() {
      this.savePrefs({ hiddenMerchants: [] });
    },

    exportSettings() {
      const blob = new Blob([exportLocalStorageSettings()], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `barfd-settings-${dayjs().format("YYYY-MM-DD")}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    },

    async importSettings(file) {
      let ok = false;
      try {
        ok = importLocalStorageSettings(await file.text());
      } catch {
        ok = false;
      }
      if (!ok) {
        this.showNotice("That file is not a valid barfd settings backup.");
        return;
      }
      reloadTrackedDeals();
      reloadPinnedDeals();
      reloadSeenDeals();
      this.prefs = loadUiPreferences();
      this.hideSeen = this.prefs.hideSeen;
      if (!this.sortBySetByUser) this.sortMethod = this.prefs.sortMethod;
      this.applyTheme(this.prefs.theme, true);
      this.showNotice("Settings restored.");
      if (this.syncToken) {
        syncTrackedDeals(this.syncToken);
        syncPinnedDeals(this.syncToken);
      }
    },

    showNotice(message) {
      this.notice = message;
      clearTimeout(this.noticeTimer);
      this.noticeTimer = setTimeout(() => { this.notice = ""; }, 4000);
    },
  },
};
</script>

<template>
  <div id="app">
    <div class="container" :class="containerClass">
      <div class="header">
        <div class="header-controls">
          <div class="filter-wrapper">
            <div class="filter-container" :class="{ 'has-active-filters': activeFilters.length > 0 }">
              <span v-for="(filter, index) in activeFilters" :key="filter" class="filter-tag">
                {{ filter }}
                <button
                  type="button"
                  class="filter-tag-clear"
                  :aria-label="`Remove filter ${filter}`"
                  title="Clear filter"
                  @click="clearFilter(index)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
              </span>
              <input
                ref="filterInput"
                v-model="filterInput"
                type="text"
                placeholder="filter"
                aria-label="Filter deals"
                class="search-input"
                :class="{ 'search-input--regex-error': isRegexError }"
                :title="isRegexError ? 'Invalid regex' : ''"
                @keyup.enter="applyFilter"
                @keyup.esc="$refs.filterInput.blur()"
              />
            </div>
          </div>
          <!-- Desktop buttons -->
          <button type="button" class="icon-button desktop-only" title="Refresh deals" aria-label="Refresh deals" :disabled="isLoading" @click="fetchDeals">
            <span class="material-symbols-outlined" :class="{ 'spinning': isLoading }" aria-hidden="true">refresh</span>
          </button>
          <div class="seen-dropdown-wrapper desktop-only">
            <button
              type="button"
              class="icon-button"
              :class="{ active: hideSeen }"
              title="Seen deals"
              aria-label="Seen deals"
              :aria-expanded="seenDropdownOpen"
              @click="toggleSeenDropdown"
            >
              <span class="material-symbols-outlined" aria-hidden="true">{{ hideSeen ? 'visibility_off' : 'visibility' }}</span>
            </button>
            <div v-if="seenDropdownOpen" class="seen-dropdown" @click.stop>
              <button type="button" class="dropdown-item" :class="{ active: hideSeen }" @click="hideSeen = !hideSeen; seenDropdownOpen = false">
                <span class="material-symbols-outlined" aria-hidden="true">{{ hideSeen ? 'visibility' : 'visibility_off' }}</span>
                <span>{{ hideSeen ? 'Show seen' : 'Hide seen' }}</span>
              </button>
              <button type="button" class="dropdown-item" @click="handleMarkAllSeen(); seenDropdownOpen = false">
                <span class="material-symbols-outlined" aria-hidden="true">done_all</span>
                <span>Mark all seen</span>
              </button>
              <button type="button" class="dropdown-item" :disabled="seen.size === 0" @click="handleClearSeen(); seenDropdownOpen = false">
                <span class="material-symbols-outlined" aria-hidden="true">ink_eraser</span>
                <span>Clear seen</span>
              </button>
            </div>
          </div>
          <div class="archived-dropdown-wrapper desktop-only">
            <button
              type="button"
              class="icon-button"
              :class="{ active: hideArchived }"
              title="Archived deals"
              aria-label="Archived deals"
              :aria-expanded="archivedDropdownOpen"
              @click="toggleArchivedDropdown"
            >
              <span class="material-symbols-outlined" aria-hidden="true">{{ hideArchived ? 'archive' : 'inventory_2' }}</span>
            </button>
            <div v-if="archivedDropdownOpen" class="seen-dropdown" @click.stop>
              <button type="button" class="dropdown-item" :class="{ active: hideArchived }" @click="hideArchived = !hideArchived; archivedDropdownOpen = false">
                <span class="material-symbols-outlined" aria-hidden="true">{{ hideArchived ? 'unarchive' : 'archive' }}</span>
                <span>{{ hideArchived ? 'Show archived' : 'Hide archived' }}</span>
              </button>
              <button type="button" class="dropdown-item" :disabled="archived.size === 0" @click="handleClearArchived(); archivedDropdownOpen = false">
                <span class="material-symbols-outlined" aria-hidden="true">inventory_2</span>
                <span>Unarchive all</span>
              </button>
            </div>
          </div>
          <button
            type="button"
            class="icon-button pinned-filter-button"
            :class="{ active: showPinnedOnly }"
            :title="pinnedButtonLabel"
            :aria-label="pinnedButtonLabel"
            :aria-pressed="showPinnedOnly"
            @click="togglePinnedOnly"
          >
            <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
            <span v-if="pinnedCount > 0" class="header-badge badge-pinned" aria-hidden="true">{{ pinnedCount }}</span>
          </button>
          <button
            type="button"
            class="icon-button tracker-button"
            :title="trackerButtonLabel"
            :aria-label="trackerButtonLabel"
            @click="openTracker"
          >
            <span class="material-symbols-outlined" aria-hidden="true">savings</span>
            <span v-if="trackedSummary.dueCount > 0" class="header-badge badge-due" aria-hidden="true">{{ trackedSummary.dueCount }}</span>
          </button>
          <button
            v-if="prefs.showMcpInHeader"
            type="button"
            class="icon-button desktop-only"
            title="MCP / AI access"
            aria-label="MCP / AI access"
            @click="openSettings"
          >
            <span class="material-symbols-outlined" aria-hidden="true">smart_toy</span>
          </button>
          <button type="button" class="icon-button desktop-only" :title="themeTitle" :aria-label="themeTitle" @click="toggleTheme">
            <span class="material-symbols-outlined" aria-hidden="true">{{ themeIcon }}</span>
          </button>
          <button type="button" class="icon-button desktop-only" title="Settings" aria-label="Settings" @click="openSettings">
            <span class="material-symbols-outlined" aria-hidden="true">settings</span>
          </button>
          <button type="button" class="icon-button desktop-only" title="Info and keyboard shortcuts (?)" aria-label="Info and keyboard shortcuts" @click="toggleInfoOverlay">
            <span class="material-symbols-outlined" aria-hidden="true">info</span>
          </button>
          <div class="mobile-menu-wrapper mobile-only">
            <button
              type="button"
              class="icon-button"
              :title="menuOpen ? 'Close menu' : 'Menu'"
              :aria-label="menuOpen ? 'Close menu' : 'Menu'"
              :aria-expanded="menuOpen"
              @click="toggleMenu"
            >
              <span class="material-symbols-outlined" aria-hidden="true">{{ menuOpen ? 'close' : 'menu' }}</span>
            </button>
            <div v-if="menuOpen" class="mobile-dropdown" @click.stop>
              <button type="button" class="dropdown-item" :disabled="isLoading" @click="handleMenuAction(fetchDeals)">
                <span class="material-symbols-outlined" :class="{ 'spinning': isLoading }" aria-hidden="true">refresh</span>
                <span>Refresh</span>
              </button>
              <button type="button" class="dropdown-item" @click="handleMenuAction(openSettings)">
                <span class="material-symbols-outlined" aria-hidden="true">settings</span>
                <span>Settings</span>
              </button>
              <button type="button" class="dropdown-item" @click="handleMenuAction(openMerchantSheet)">
                <span class="material-symbols-outlined" aria-hidden="true">storefront</span>
                <span>Merchants ({{ prefs.hiddenMerchants.length }} hidden)</span>
              </button>
              <div class="dropdown-divider"></div>
              <div class="dropdown-section-label">Pinned deals</div>
              <button type="button" class="dropdown-item" :class="{ active: showPinnedOnly }" @click="handleMenuAction(togglePinnedOnly)">
                <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
                <span>{{ showPinnedOnly ? 'Show all deals' : `Pinned only (${pinnedCount})` }}</span>
              </button>
              <button type="button" class="dropdown-item" :disabled="pinnedCount === 0" @click="handleMenuAction(handleClearPinned)">
                <span class="material-symbols-outlined" aria-hidden="true">keep_off</span>
                <span>Unpin all</span>
              </button>
              <div class="dropdown-divider"></div>
              <div class="dropdown-section-label">Seen deals</div>
              <button type="button" class="dropdown-item" :class="{ active: hideSeen }" @click="handleMenuAction(() => { hideSeen = !hideSeen })">
                <span class="material-symbols-outlined" aria-hidden="true">{{ hideSeen ? 'visibility' : 'visibility_off' }}</span>
                <span>{{ hideSeen ? 'Show seen' : 'Hide seen' }}</span>
              </button>
              <button type="button" class="dropdown-item" @click="handleMenuAction(handleMarkAllSeen)">
                <span class="material-symbols-outlined" aria-hidden="true">done_all</span>
                <span>Mark all seen</span>
              </button>
              <button type="button" class="dropdown-item" :disabled="seen.size === 0" @click="handleMenuAction(handleClearSeen)">
                <span class="material-symbols-outlined" aria-hidden="true">ink_eraser</span>
                <span>Clear seen</span>
              </button>
              <div class="dropdown-divider"></div>
              <div class="dropdown-section-label">Archived deals</div>
              <button type="button" class="dropdown-item" :class="{ active: hideArchived }" @click="handleMenuAction(() => { hideArchived = !hideArchived })">
                <span class="material-symbols-outlined" aria-hidden="true">{{ hideArchived ? 'unarchive' : 'archive' }}</span>
                <span>{{ hideArchived ? 'Show archived' : 'Hide archived' }}</span>
              </button>
              <button type="button" class="dropdown-item" :disabled="archived.size === 0" @click="handleMenuAction(handleClearArchived)">
                <span class="material-symbols-outlined" aria-hidden="true">inventory_2</span>
                <span>Unarchive all</span>
              </button>
              <div class="dropdown-divider"></div>
              <button type="button" class="dropdown-item" @click="handleMenuAction(toggleInfoOverlay)">
                <span class="material-symbols-outlined" aria-hidden="true">info</span>
                <span>Info</span>
              </button>
              <button type="button" class="dropdown-item" @click="handleMenuAction(toggleTheme)">
                <span class="material-symbols-outlined" aria-hidden="true">{{ themeIcon }}</span>
                <span>{{ themeTitle.split('(')[0].trim() }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="feed-status-bar">
          <span class="feed-status-bar__summary" :class="feedStatusClass" :title="feedStatusTitle" role="status">
            <strong>barfd</strong>
            <span v-if="showPinnedOnly">· Showing {{ filteredTopics.length }} of {{ pinnedCount }} pinned {{ pinnedCount === 1 ? 'deal' : 'deals' }}</span>
            <span v-else>· Showing {{ filteredTopics.length }} of {{ totalAvailableCount }} deals</span>
            <span v-if="!showPinnedOnly && pinnedCount > 0">· {{ pinnedCount }} pinned</span>
            <span v-if="feedUpdatedLabel">· {{ feedUpdatedLabel }}</span>
            <span v-if="health && health.ok === false">· Refresh failing</span>
          </span>
          <button
            v-if="hotCount > 0 || showHotOnly"
            type="button"
            class="feed-status-bar__action feed-status-bar__action--hot"
            :class="{ active: showHotOnly }"
            :aria-pressed="showHotOnly"
            title="Show deals actively discussed right now"
            @click="showHotOnly = !showHotOnly"
          >
            <span class="material-symbols-outlined" aria-hidden="true">local_fire_department</span>
            Hot now ({{ hotCount }})
          </button>
          <button v-if="showPinnedOnly" type="button" class="feed-status-bar__action" @click="showPinnedOnly = false">
            Show all
          </button>
          <button
            v-if="showPinnedOnly && pinnedCount > 0"
            type="button"
            class="feed-status-bar__action feed-status-bar__action--unpin"
            :class="{ 'feed-status-bar__action--danger': confirmingUnpinAll }"
            @click="requestClearPinned"
          >
            {{ confirmingUnpinAll ? 'Confirm unpin all' : 'Unpin all' }}
          </button>
          <span v-if="combinedSyncStatus === 'error' && combinedSyncError" class="feed-status-bar__error-group" role="status">
            <span class="feed-status-bar__error">{{ combinedSyncError }}</span>
            <button
              v-if="isSyncTokenRejected"
              type="button"
              class="feed-status-bar__action"
              @click="openSettings({ focusToken: true })"
            >
              Fix in Settings
            </button>
            <button
              v-if="isSyncTokenRejected"
              type="button"
              class="feed-status-bar__action"
              @click="clearRejectedToken"
            >
              Clear token
            </button>
          </span>
          <span v-if="notice" class="feed-status-bar__notice" role="status">{{ notice }}</span>
          <div class="feed-status-bar__controls">
            <ColumnsPopover
              :open="columnsPopoverOpen"
              :columns="columns"
              :column-order="columnOrder"
              :column-widths="effectiveColumnWidths"
              :pinned-columns="pinnedColumns"
              :viewport-width="viewportWidth"
              :has-tags="hasAnyTags"
              @toggle="toggleColumnsPopover"
              @update-column="updateColumnVisibility"
              @reorder="updateColumnOrder"
              @reset="resetTableColumns"
            />
            <select
              class="feed-status-bar__sort"
              aria-label="Sort deals"
              :value="sortMethod"
              @change="setSortMethod($event.target.value)"
            >
              <option v-for="opt in sortOptions" :key="opt.key" :value="opt.key">Sort: {{ opt.label }}</option>
            </select>
          </div>
        </div>
      </div>

      <div v-if="isLoading && topics.length === 0" class="loading-container">
        <span class="material-symbols-outlined spinning loading-spinner" aria-hidden="true">refresh</span>
        <p>Loading deals...</p>
      </div>
      <div v-else class="cards-wrapper">
        <div v-if="isLoading" class="loading-overlay">
          <span class="material-symbols-outlined spinning loading-spinner" aria-hidden="true">refresh</span>
        </div>
        <div class="list-view">
          <div v-if="filteredTopics.length === 0" class="empty-state">
            <span class="material-symbols-outlined" aria-hidden="true">{{ showPinnedOnly && pinnedCount === 0 ? 'push_pin' : 'search_off' }}</span>
            <p v-if="showPinnedOnly && pinnedCount === 0">No pinned deals yet. Click the pin icon or press p on a deal to pin it.</p>
            <p v-else-if="showPinnedOnly">No pinned deals match your filters.</p>
            <p v-else-if="showHotOnly">No deals are actively buzzing right now.</p>
            <p v-else>No deals match your filters.</p>
            <div class="empty-state-actions">
              <button v-if="activeFilters.length > 0" type="button" class="empty-state-button" @click="clearAllFilters">
                Clear filters
              </button>
              <button v-if="showPinnedOnly || showHotOnly" type="button" class="empty-state-button" @click="showPinnedOnly = false; showHotOnly = false">
                Show all deals
              </button>
            </div>
          </div>
          <template v-else>
            <div class="table-scroll" role="region" aria-label="Deal list" tabindex="0">
              <table class="deal-table" :class="tableClasses" :style="tableStyle">
                <caption class="sr-only">RedFlagDeals deals</caption>
                <colgroup>
                  <col
                    v-for="col in renderedColumns"
                    :key="col.key"
                    :class="colClass(col)"
                    :style="colStyle(col)"
                  />
                </colgroup>
                <thead>
                  <tr>
                    <th
                      v-for="col in renderedColumns"
                      :key="col.key"
                      scope="col"
                      :data-col-key="col.key"
                      :class="thClass(col)"
                      :aria-sort="col.sortKey ? sortAriaSort(col.sortKey) : undefined"
                      :title="col.headerTitle || undefined"
                      draggable="true"
                      @dragstart="onHeaderDragStart(col, $event)"
                      @dragover="onHeaderDragOver(col, $event)"
                      @drop="onHeaderDrop(col, $event)"
                      @dragend="onHeaderDragEnd"
                    >
                      <button
                        v-if="col.sortKey"
                        type="button"
                        class="table-sort-button"
                        :class="{ active: sortMethod === col.sortKey }"
                        :title="col.sortTitle"
                        @click="setSortMethod(col.sortKey)"
                      >
                        {{ col.label }} <span class="table-sort-indicator">{{ sortIndicator(col.sortKey) }}</span>
                      </button>
                      <span v-else>{{ col.label }}</span>
                      <span
                        class="col-resize-handle"
                        role="separator"
                        aria-orientation="vertical"
                        :aria-label="`Resize ${col.label} column`"
                        title="Drag to resize · double-click to reset"
                        @pointerdown.stop.prevent="startColumnResize(col, $event)"
                        @dblclick.stop="resetColumnWidth(col.key)"
                        @click.stop
                      ></span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="topic in displayedTopics"
                    :key="topic.topic_id"
                    class="deal-row"
                    :data-topic-id="topic.topic_id"
                    :class="{
                      'deal-row--seen': seen.has(String(topic.topic_id)),
                      'deal-row--archived': archived.has(String(topic.topic_id)),
                      'deal-row--pinned': pinnedIds.has(String(topic.topic_id)),
                      'deal-row--pinned-last': lastPinnedDisplayedId === String(topic.topic_id),
                      'deal-row--off-feed': Boolean(topic._pinnedOffFeed),
                      'deal-row--hot': isHotDeal(topic),
                      'deal-row--selected': selectedTopicId === String(topic.topic_id),
                    }"
                    :aria-selected="selectedTopicId === String(topic.topic_id) ? 'true' : undefined"
                    @click.capture="onDealClick(topic, $event)"
                  >
                    <template v-for="col in renderedColumns" :key="col.key">
                      <td v-if="col.key === 'score'" class="deal-table__score">
                        <span
                          class="score-bubble"
                          :class="{
                            positive: topic.score != null && topic.score > 0,
                            negative: topic.score != null && topic.score < 0,
                            neutral: topic.score == null || topic.score === 0,
                          }"
                        >
                          <span v-if="topic.score == null">—</span>
                          <span v-else-if="topic.score > 0">+{{ topic.score }}</span>
                          <span v-else>{{ topic.score }}</span>
                        </span>
                      </td>
                      <td v-else-if="col.key === 'title'" class="deal-table__title">
                        <span v-if="isHotDeal(topic)" class="hot-deal-icon" title="Hot deal" aria-label="Hot deal">🔥</span>
                        <a
                          :href="threadUrl(topic)"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="deal-title"
                          :title="topic.title"
                          v-html="highlightText(topic.title)"
                        ></a>
                      </td>
                      <td v-else-if="col.key === 'dealer'" class="deal-table__dealer">
                        <button
                          v-if="topic.Offer?.dealer_name"
                          type="button"
                          class="deal-table__dealer-button"
                          :title="`Filter by ${topic.Offer.dealer_name}`"
                          @click="filterByDealer(topic.Offer.dealer_name)"
                          v-html="highlightText(topic.Offer.dealer_name)"
                        ></button>
                        <span v-else class="deal-table__muted">—</span>
                      </td>
                      <td v-else-if="col.key === 'tags'" class="deal-table__tags col-tags">
                        <button
                          v-for="tag in visibleTags(topic.tags)"
                          :key="tag"
                          type="button"
                          class="tag-pill"
                          :class="{ active: isTagActive(tag) }"
                          :aria-pressed="isTagActive(tag)"
                          :title="isTagActive(tag) ? `Remove #${tag} filter` : `Filter by #${tag}`"
                          @click="toggleTagFilter(tag)"
                        >{{ tag }}</button>
                      </td>
                      <td
                        v-else-if="col.key === 'votes'"
                        class="deal-table__votes col-votes"
                        :class="{ 'deal-table__votes--controversial': getVoteBreakdown(topic).isControversial }"
                        :title="getVoteBreakdown(topic).ratio === null ? 'No votes' : `${getVoteBreakdown(topic).ratio}% upvoted`"
                      >{{ getVoteBreakdown(topic).label }}</td>
                      <td v-else-if="col.key === 'replies'" class="deal-table__number">{{ formatCount(topic.total_replies) }}</td>
                      <td v-else-if="col.key === 'views'" class="deal-table__number col-views">{{ formatCount(topic.total_views) }}</td>
                      <td v-else-if="col.key === 'posted'" class="deal-table__date col-posted" :title="topic._pinnedOffFeed ? 'Off feed' : formatDate(topic.post_time)">{{ formatTableDate(topic.post_time) }}</td>
                      <td v-else-if="col.key === 'last_reply'" class="deal-table__date col-last-reply" :title="topic._pinnedOffFeed ? 'Off feed' : formatDate(topic.last_post_time)">{{ formatTableDate(topic.last_post_time) }}</td>
                      <td
                        v-else-if="col.key === 'expires'"
                        class="deal-table__expires col-expires"
                        :class="dealExpiry(topic) ? `deal-table__expires--${dealExpiry(topic).urgency}` : ''"
                        :title="dealExpiry(topic)?.title || 'No expiry listed'"
                      >{{ dealExpiry(topic)?.label || "—" }}</td>
                      <td v-else-if="col.key === 'status'" class="deal-table__status" :title="freshnessStatus(topic).description">
                        <span class="freshness-indicator" :class="`freshness-indicator--${freshnessStatus(topic).key}`">
                          <span class="material-symbols-outlined freshness-icon" aria-hidden="true">{{ freshnessStatus(topic).icon }}</span>
                          {{ freshnessStatus(topic).label }}<span v-if="freshnessStatus(topic).detail" class="freshness-detail">{{ freshnessStatus(topic).detail }}</span>
                        </span>
                      </td>
                      <td v-else-if="col.key === 'age'" class="deal-table__age col-age" :title="topic._pinnedOffFeed ? 'Off feed' : `Posted ${formatDate(topic.post_time)}`">{{ formatDealAge(topic.post_time) }}</td>
                      <td v-else-if="col.key === 'links'" class="deal-table__links">
                        <div class="deal-table__links-grid">
                          <a
                            :href="threadUrl(topic)"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="table-icon-link"
                            title="Open thread"
                            aria-label="Open thread"
                          >
                            <span class="material-symbols-outlined" aria-hidden="true">forum</span>
                          </a>
                          <a
                            v-if="safeOfferUrl(topic)"
                            :href="safeOfferUrl(topic)"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="table-icon-link"
                            title="Open offer"
                            aria-label="Open offer"
                          >
                            <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
                          </a>
                          <span v-else class="table-icon-slot" aria-hidden="true"></span>
                          <button
                            type="button"
                            class="table-icon-link table-action-button"
                            :class="{ 'table-action-button--pinned': isPinned(topic.topic_id) }"
                            :title="isPinned(topic.topic_id) ? 'Unpin deal' : 'Pin deal'"
                            :aria-label="isPinned(topic.topic_id) ? 'Unpin deal' : 'Pin deal'"
                            :aria-pressed="isPinned(topic.topic_id)"
                            @click.stop="togglePin(topic)"
                          >
                            <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
                          </button>
                          <button
                            type="button"
                            class="table-icon-link table-action-button"
                            :class="{ 'table-action-button--tracked': isDealTracked(topic.topic_id) }"
                            :title="isDealTracked(topic.topic_id) ? 'Edit logged deal' : 'Log or track deal'"
                            :aria-label="isDealTracked(topic.topic_id) ? 'Edit logged deal' : 'Log or track deal'"
                            @click.stop="openTrackModal(topic)"
                          >
                            <span class="material-symbols-outlined" aria-hidden="true">{{ isDealTracked(topic.topic_id) ? 'bookmark_added' : 'bookmark_add' }}</span>
                          </button>
                          <button
                            type="button"
                            class="table-icon-link table-action-button"
                            :class="{ 'table-action-button--archived': isArchived(topic.topic_id) }"
                            :title="isArchived(topic.topic_id) ? 'Unarchive deal' : 'Archive deal'"
                            :aria-label="isArchived(topic.topic_id) ? 'Unarchive deal' : 'Archive deal'"
                            :aria-pressed="isArchived(topic.topic_id)"
                            @click.stop="toggleArchive(topic)"
                          >
                            <span class="material-symbols-outlined" aria-hidden="true">{{ isArchived(topic.topic_id) ? 'unarchive' : 'archive' }}</span>
                          </button>
                        </div>
                      </td>
                    </template>
                  </tr>
                </tbody>
              </table>
            </div>

            <ul class="mobile-deals-list" aria-label="Deals">
              <li
                v-for="topic in displayedTopics"
                :key="topic.topic_id"
                class="deal-card"
                :data-topic-id="topic.topic_id"
                :class="{
                  'deal-row--seen': seen.has(String(topic.topic_id)),
                  'deal-row--archived': archived.has(String(topic.topic_id)),
                  'deal-row--pinned': pinnedIds.has(String(topic.topic_id)),
                  'deal-row--off-feed': Boolean(topic._pinnedOffFeed),
                  'deal-row--selected': selectedTopicId === String(topic.topic_id),
                }"
                @click.capture="onDealClick(topic, $event)"
              >
                <div class="deal-card__top">
                  <span
                    class="score-bubble"
                    :class="{
                      positive: topic.score != null && topic.score > 0,
                      negative: topic.score != null && topic.score < 0,
                      neutral: topic.score == null || topic.score === 0,
                    }"
                  >{{ topic.score == null ? '—' : topic.score > 0 ? `+${topic.score}` : topic.score }}</span>
                  <button
                    v-if="topic.Offer?.dealer_name"
                    type="button"
                    class="deal-table__dealer-button"
                    :title="`Filter by ${topic.Offer.dealer_name}`"
                    @click="filterByDealer(topic.Offer.dealer_name)"
                  >{{ topic.Offer.dealer_name }}</button>
                  <span
                    v-if="columns.expires && dealExpiry(topic)"
                    class="expiry-pill"
                    :class="`expiry-pill--${dealExpiry(topic).urgency}`"
                    :title="dealExpiry(topic).title"
                  >{{ dealExpiry(topic).label }}</span>
                  <span
                    class="freshness-pill freshness-indicator"
                    :class="`freshness-indicator--${freshnessStatus(topic).key}`"
                    :title="freshnessStatus(topic).description"
                  >
                    <span v-if="freshnessStatus(topic).key === 'hot'" class="material-symbols-outlined freshness-icon" aria-hidden="true">local_fire_department</span>
                    {{ freshnessStatus(topic).label }}<span v-if="freshnessStatus(topic).detail" class="freshness-detail">{{ freshnessStatus(topic).detail }}</span>
                  </span>
                  <div class="deal-card__actions">
                    <a
                      v-if="safeOfferUrl(topic)"
                      :href="safeOfferUrl(topic)"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="table-icon-link"
                      aria-label="Open offer"
                    >
                      <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
                    </a>
                    <button
                      type="button"
                      class="table-icon-link table-action-button"
                      :class="{ 'table-action-button--pinned': isPinned(topic.topic_id) }"
                      :aria-label="isPinned(topic.topic_id) ? 'Unpin deal' : 'Pin deal'"
                      :aria-pressed="isPinned(topic.topic_id)"
                      @click.stop="togglePin(topic)"
                    >
                      <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
                    </button>
                    <button
                      type="button"
                      class="table-icon-link table-action-button"
                      :class="{ 'table-action-button--tracked': isDealTracked(topic.topic_id) }"
                      :aria-label="isDealTracked(topic.topic_id) ? 'Edit logged deal' : 'Log or track deal'"
                      @click.stop="openTrackModal(topic)"
                    >
                      <span class="material-symbols-outlined" aria-hidden="true">{{ isDealTracked(topic.topic_id) ? 'bookmark_added' : 'bookmark_add' }}</span>
                    </button>
                    <button
                      type="button"
                      class="table-icon-link table-action-button"
                      :class="{ 'table-action-button--archived': isArchived(topic.topic_id) }"
                      :aria-label="isArchived(topic.topic_id) ? 'Unarchive deal' : 'Archive deal'"
                      :aria-pressed="isArchived(topic.topic_id)"
                      @click.stop="toggleArchive(topic)"
                    >
                      <span class="material-symbols-outlined" aria-hidden="true">{{ isArchived(topic.topic_id) ? 'unarchive' : 'archive' }}</span>
                    </button>
                  </div>
                </div>
                <p class="deal-card__title">
                  <span v-if="isHotDeal(topic)" class="hot-deal-icon" aria-label="Hot deal">🔥</span>
                  <a
                    :href="threadUrl(topic)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="deal-title"
                    v-html="highlightText(topic.title)"
                  ></a>
                </p>
                <div v-if="columns.tags && visibleTags(topic.tags).length" class="deal-card__tags">
                  <button
                    v-for="tag in visibleTags(topic.tags)"
                    :key="tag"
                    type="button"
                    class="tag-pill"
                    :class="{ active: isTagActive(tag) }"
                    :aria-pressed="isTagActive(tag)"
                    @click="toggleTagFilter(tag)"
                  >{{ tag }}</button>
                </div>
                <div class="deal-card__meta">
                  <template v-if="topic._pinnedOffFeed">
                    <span>Pinned snapshot</span>
                    <span v-if="topic._pinnedAt">Pinned {{ formatTableDate(topic._pinnedAt) }}</span>
                  </template>
                  <template v-else>
                    <span>{{ formatCount(topic.total_replies) }} replies</span>
                    <span>{{ formatCount(topic.total_views) }} views</span>
                    <span v-if="columns.votes" :class="{ 'votes--controversial': getVoteBreakdown(topic).isControversial }">{{ getVoteBreakdown(topic).label }}</span>
                    <span :title="`Posted ${formatDate(topic.post_time)}`">{{ formatDealAge(topic.post_time) }} old</span>
                  </template>
                </div>
              </li>
            </ul>

            <div v-if="hasMoreDisplayedTopics" class="load-more-status">
              Showing {{ displayedTopics.length }} of {{ filteredTopics.length }} deals. Scroll for more.
            </div>
          </template>
        </div>
      </div>
    </div>

    <InfoOverlay :visible="infoOverlayVisible" @close="toggleInfoOverlay" />
    <MerchantSheet
      v-if="merchantSheetVisible"
      v-model:search="merchantSearch"
      :hidden-options="merchantHiddenOptions"
      :visible-options="merchantVisibleOptions"
      :hidden-count="prefs.hiddenMerchants.length"
      @close="closeMerchantSheet"
      @hide-merchant="hideMerchant"
      @unhide-merchant="unhideMerchant"
      @clear-hidden="clearHiddenMerchants"
    />
    <TrackDealModal
      :visible="trackModalVisible"
      :prefill="trackPrefill"
      :archive-by-default="prefs.archiveOnTrack"
      :is-pinned-deal="trackTargetIsPinned"
      @close="closeTrackModal"
      @save="saveTracked"
    />
    <TrackerDrawer
      :visible="trackerVisible"
      :items="trackedDeals"
      :summary="trackedSummary"
      :topics-by-id="topicsById"
      :sync-status="syncStatus"
      :sync-error="syncError"
      @close="trackerVisible = false"
      @add-manual="openManualTrack"
      @edit="editTracked"
      @mark-received="markReceived"
      @snooze="snoozeTracked"
      @delete="deleteTracked"
      @sync-now="syncNow"
    />
    <SettingsPanel
      :visible="settingsVisible"
      :preferences="prefs"
      :sync-token="syncToken"
      :sync-status="combinedSyncStatus"
      :sync-error="combinedSyncError"
      :hidden-merchants-count="prefs.hiddenMerchants.length"
      :viewport-width="viewportWidth"
      :focus-token="settingsFocusToken"
      @close="closeSettings"
      @update:preferences="updatePreferences"
      @update:sync-token="updateSyncToken"
      @open-merchants="openMerchantSheetFromSettings"
      @export-settings="exportSettings"
      @import-settings="importSettings"
    />
  </div>
</template>

<style scoped>
.cards-wrapper {
  position: relative;
}

.loading-overlay {
  position: absolute;
  inset: 0;
  background-color: rgba(128, 128, 128, 0.3);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  border-radius: 12px;
}

.loading-overlay .loading-spinner {
  font-size: 48px;
  color: var(--text-primary);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 48px 20px;
  border: 1px dashed var(--border-color-light);
  border-radius: 8px;
  background-color: var(--bg-secondary);
  color: var(--text-secondary);
  text-align: center;
}

.empty-state .material-symbols-outlined {
  font-size: 36px;
}

.empty-state p {
  margin: 0;
  color: var(--text-primary);
  font-weight: 600;
}

.empty-state-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}

.empty-state-button {
  padding: 8px 12px;
  border: 1px solid var(--border-color-light);
  border-radius: 4px;
  background-color: var(--bg-input);
  color: var(--text-primary);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  transition: all 0.2s ease;
}

.empty-state-button:hover {
  border-color: color-mix(in srgb, var(--accent) 32%, var(--border-color-hover));
  color: var(--accent);
}

.load-more-status {
  padding: 16px;
  color: var(--text-secondary);
  font-size: 13px;
  text-align: center;
}

/* ============================================
   Filter Wrapper & Regex UI
   ============================================ */

.filter-wrapper {
  flex: 1;
  max-width: 500px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

/* Override filter-container's own flex sizing since wrapper owns the width */
.filter-wrapper .filter-container {
  max-width: 100%;
  flex: unset;
  flex-wrap: wrap;
}

.search-input--regex-error {
  border-color: #c0392b !important;
  box-shadow: 0 0 0 2px rgba(192, 57, 43, 0.25) !important;
}

.seen-dropdown-wrapper,
.archived-dropdown-wrapper {
  position: relative;
}

.seen-dropdown {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  background-color: var(--bg-secondary);
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  box-shadow: 0 4px 12px var(--shadow-medium);
  min-width: 170px;
  z-index: 100;
  overflow: hidden;
}

.tracker-button {
  position: relative;
}

.feed-status-bar__notice {
  color: var(--text-primary);
  font-weight: 600;
}

.deal-row--seen:not(.deal-row--pinned),
.deal-card.deal-row--seen:not(.deal-row--pinned) {
  opacity: 0.4;
  transition: opacity 0.2s ease;
}

.deal-row--seen:hover,
.deal-row--seen:focus-within {
  opacity: 1;
}
</style>
