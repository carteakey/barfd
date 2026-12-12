<script>
import {
  TRACKED_DEAL_STATUS_LABELS,
  TRACKED_DEAL_TYPE_LABELS,
  daysUntil,
  downloadTrackedDealIcs,
  isTrackedDealDue,
  isTrackedDealOpen,
  sortTrackedDeals,
  summarizeTrackedDeals,
  toIsoDate,
} from "../composables/useTrackedDeals.js";

const FILTERS = [
  { key: "due", label: "Due" },
  { key: "active", label: "Waiting" },
  { key: "used", label: "Used" },
  { key: "all", label: "All" },
];

const PERIODS = [
  { key: "all", label: "All time" },
  { key: "month", label: "This month" },
  { key: "year", label: "This year" },
];

const SYNC_LABELS = {
  local: "Local only",
  synced: "Synced",
  syncing: "Syncing…",
  error: "Sync error",
};

const SYNC_ICONS = {
  local: "cloud_off",
  synced: "cloud_done",
  syncing: "cloud_sync",
  error: "sync_problem",
};

const currency = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 2 });

export default {
  name: "TrackerDrawer",

  props: {
    visible: { type: Boolean, default: false },
    items: { type: Array, default: () => [] },
    summary: {
      type: Object,
      default: () => ({ total: 0, dueCount: 0, activeCount: 0, usedCount: 0, waitingAmount: 0, savedAmount: 0, spentAmount: 0 }),
    },
    /** Optional map of topic_id -> topic, used to show thread activity since sign-up. */
    topicsById: { type: Object, default: () => ({}) },
    syncStatus: { type: String, default: "local" },
    syncError: { type: String, default: "" },
  },

  emits: ["close", "add-manual", "edit", "mark-received", "snooze", "delete", "sync-now"],

  data() {
    return {
      filter: "due",
      period: "all",
      filters: FILTERS,
      periods: PERIODS,
      pointerDownOutside: false,
      confirmingDelete: "",
    };
  },

  computed: {
    periodItems() {
      if (this.period === "all") return this.items;
      const today = toIsoDate();
      const prefix = this.period === "month" ? today.slice(0, 7) : today.slice(0, 4);
      return this.items.filter((item) => (item.signed_up_at || "").startsWith(prefix));
    },
    periodSummary() {
      if (this.period === "all") return this.summary;
      return summarizeTrackedDeals(this.periodItems);
    },
    sortedItems() {
      return sortTrackedDeals(this.periodItems);
    },
    counts() {
      const now = new Date();
      return {
        due: this.periodItems.filter((item) => isTrackedDealDue(item, now)).length,
        active: this.periodItems.filter(isTrackedDealOpen).length,
        used: this.periodItems.filter((item) => item.status === "used" || item.status === "received").length,
        all: this.periodItems.length,
      };
    },
    visibleItems() {
      const now = new Date();
      switch (this.filter) {
        case "due": return this.sortedItems.filter((item) => isTrackedDealDue(item, now));
        case "active": return this.sortedItems.filter(isTrackedDealOpen);
        case "used":
          return [...this.periodItems]
            .filter((item) => item.status === "used" || item.status === "received")
            .sort((a, b) => (b.signed_up_at || "").localeCompare(a.signed_up_at || "") || b.created_at.localeCompare(a.created_at));
        default: return this.sortedItems;
      }
    },
    syncLabel() {
      return SYNC_LABELS[this.syncStatus] ?? SYNC_LABELS.local;
    },
    syncIcon() {
      return SYNC_ICONS[this.syncStatus] ?? SYNC_ICONS.local;
    },
    emptyMessage() {
      if (!this.items.length) return "No deals logged yet. Click Log/Track on any deal, or add one manually.";
      if (!this.periodItems.length) return "No deals logged in this period.";
      return {
        due: "Nothing due. You're all caught up.",
        active: "No open follow-ups.",
        used: "No used or received deals yet.",
      }[this.filter] ?? "Nothing here.";
    },
  },

  watch: {
    visible: {
      handler(open) {
        if (open) this.open();
        else if (this.$refs.dialogEl?.open) this.$refs.dialogEl.close();
      },
      flush: "post",
    },
  },

  mounted() {
    if (this.visible) this.open();
  },

  beforeUnmount() {
    this.detachLightDismissFallback();
  },

  methods: {
    open() {
      const dialog = this.$refs.dialogEl;
      if (!dialog || dialog.open) return;
      this.period = "all";
      // Land on whatever needs attention; fall back to waiting, then used, then all.
      this.filter = this.counts.due ? "due" : this.counts.active ? "active" : this.counts.used ? "used" : "all";
      this.confirmingDelete = "";
      dialog.showModal();
      this.attachLightDismissFallback();
    },

    onDialogClose() {
      this.detachLightDismissFallback();
      if (this.visible) this.$emit("close");
    },

    attachLightDismissFallback() {
      if (typeof HTMLDialogElement === "undefined" || "closedBy" in HTMLDialogElement.prototype) return;
      document.addEventListener("pointerdown", this.onPointerDown, true);
      document.addEventListener("pointerup", this.onPointerUp, true);
    },

    detachLightDismissFallback() {
      document.removeEventListener("pointerdown", this.onPointerDown, true);
      document.removeEventListener("pointerup", this.onPointerUp, true);
      this.pointerDownOutside = false;
    },

    isOutside(event) {
      const rect = this.$refs.dialogEl?.getBoundingClientRect();
      if (!rect) return false;
      return event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
    },

    onPointerDown(event) {
      this.pointerDownOutside = this.isOutside(event);
    },

    onPointerUp(event) {
      if (this.pointerDownOutside && this.isOutside(event)) this.$refs.dialogEl?.close();
      this.pointerDownOutside = false;
    },

    formatMoney(amount) {
      return currency.format(amount || 0);
    },

    typeLabel(type) {
      return TRACKED_DEAL_TYPE_LABELS[type] ?? "Other";
    },

    statusLabel(status) {
      return TRACKED_DEAL_STATUS_LABELS[status] ?? status;
    },

    isDue(item) {
      return isTrackedDealDue(item);
    },

    isOpen(item) {
      return isTrackedDealOpen(item);
    },

    /** `{ text, tone }` for the countdown/status badge. */
    dueBadge(item) {
      if (!isTrackedDealOpen(item)) {
        const done = item.status === "received" || item.status === "used";
        return { text: this.statusLabel(item.status), tone: done ? "done" : "muted" };
      }
      const deadlineDays = daysUntil(item.deadline_at);
      if (deadlineDays !== null && deadlineDays <= 0) {
        return { text: deadlineDays === 0 ? "Deadline today" : `Deadline passed ${-deadlineDays}d ago`, tone: "due" };
      }
      const days = daysUntil(item.follow_up_at);
      if (days === null) return { text: "No date", tone: "muted" };
      if (days < 0) return { text: `Overdue ${-days}d`, tone: "due" };
      if (days === 0) return { text: "Due today", tone: "due" };
      if (days <= 7) return { text: `In ${days}d`, tone: "soon" };
      return { text: `In ${days}d`, tone: "later" };
    },

    /** Replies on the RFD thread since sign-up, when the topic is in the current feed. */
    threadActivity(item) {
      const topic = item.topic_id ? this.topicsById?.[item.topic_id] : null;
      if (!topic) return "";
      const lastPost = topic.last_post_time || topic.post_time;
      if (!lastPost || !item.signed_up_at) return "";
      const lastPostDate = String(lastPost).slice(0, 10);
      if (lastPostDate < item.signed_up_at) return "";
      const replies = Number(topic.total_replies ?? topic.replies);
      return Number.isFinite(replies) ? `Thread active · ${replies} replies` : "Thread active since sign-up";
    },

    notesPreview(notes) {
      if (!notes) return "";
      const line = notes.replace(/\s+/g, " ").trim();
      return line.length > 140 ? `${line.slice(0, 137)}…` : line;
    },

    downloadIcs(item) {
      downloadTrackedDealIcs(item);
    },

    requestDelete(item) {
      if (this.confirmingDelete === item.id) {
        this.confirmingDelete = "";
        this.$emit("delete", item.id);
      } else {
        this.confirmingDelete = item.id;
      }
    },

    addManual() {
      const defaultMode = this.filter === "due" || this.filter === "active" ? "follow_up" : "used";
      this.$emit("add-manual", defaultMode);
    },
  },
};
</script>

<template>
  <dialog
    ref="dialogEl"
    class="tracker-drawer"
    closedby="any"
    aria-labelledby="tracker-drawer-title"
    @close="onDialogClose"
  >
    <header class="tracker-drawer__header">
      <h1 id="tracker-drawer-title">
        <span class="material-symbols-outlined" aria-hidden="true">savings</span>
        My deals
      </h1>
      <div class="tracker-drawer__header-actions">
        <button
          type="button"
          class="sync-pill"
          :class="`sync-pill--${syncStatus}`"
          :title="syncError || syncLabel"
          :disabled="syncStatus === 'syncing'"
          @click="$emit('sync-now')"
        >
          <span class="material-symbols-outlined" aria-hidden="true">{{ syncIcon }}</span>
          {{ syncLabel }}
        </button>
        <button type="button" class="icon-btn" aria-label="Close" @click="$refs.dialogEl.close()">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </div>
    </header>

    <p v-if="syncStatus === 'error' && syncError" class="tracker-drawer__sync-error" role="status">{{ syncError }}</p>

    <div class="period-bar" role="group" aria-label="Time period">
      <button
        v-for="option in periods"
        :key="option.key"
        type="button"
        class="period-pill"
        :aria-pressed="period === option.key"
        @click="period = option.key"
      >{{ option.label }}</button>
    </div>

    <dl class="summary-strip">
      <div class="summary-strip__cell" :class="{ 'summary-strip__cell--alert': periodSummary.dueCount > 0 }">
        <dt>Due</dt>
        <dd>{{ periodSummary.dueCount }}</dd>
      </div>
      <div class="summary-strip__cell">
        <dt>Waiting</dt>
        <dd>{{ formatMoney(periodSummary.waitingAmount) }}</dd>
      </div>
      <div class="summary-strip__cell" :class="{ 'summary-strip__cell--saved': (periodSummary.savedAmount ?? periodSummary.receivedAmount) > 0 }">
        <dt>Saved</dt>
        <dd>{{ formatMoney(periodSummary.savedAmount ?? periodSummary.receivedAmount) }}</dd>
      </div>
      <div class="summary-strip__cell">
        <dt>Spent</dt>
        <dd>{{ formatMoney(periodSummary.spentAmount) }}</dd>
      </div>
    </dl>

    <div class="tracker-drawer__toolbar">
      <div class="filter-tabs" role="group" aria-label="Filter logged deals">
        <button
          v-for="tab in filters"
          :key="tab.key"
          type="button"
          class="filter-tab"
          :aria-pressed="filter === tab.key"
          @click="filter = tab.key"
        >
          {{ tab.label }}
          <span class="filter-tab__count">{{ counts[tab.key] }}</span>
        </button>
      </div>
      <button type="button" class="btn btn--primary" autofocus @click="addManual">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        Add
      </button>
    </div>

    <ul v-if="visibleItems.length" class="tracker-list">
      <li
        v-for="item in visibleItems"
        :key="item.id"
        class="tracker-card"
        :class="{
          'tracker-card--due': isDue(item),
          'tracker-card--used': item.status === 'used' || item.status === 'received',
          'tracker-card--closed': !isOpen(item) && item.status !== 'used' && item.status !== 'received',
        }"
      >
        <div class="tracker-card__top">
          <div class="tracker-card__heading">
            <h2 class="tracker-card__title">{{ item.title }}</h2>
            <p v-if="item.dealer || item.type !== 'other'" class="tracker-card__meta">
              <span v-if="item.dealer" class="tracker-card__dealer">{{ item.dealer }}</span>
              <span v-if="item.type !== 'other'" class="type-badge">{{ typeLabel(item.type) }}</span>
            </p>
          </div>
          <span class="due-badge" :class="`due-badge--${dueBadge(item).tone}`">{{ dueBadge(item).text }}</span>
        </div>

        <p class="tracker-card__money">
          <span v-if="item.spent_amount != null" class="money-chip money-chip--spent">
            Spent {{ formatMoney(item.spent_amount) }}
          </span>
          <span v-if="item.expected_value || item.expected_amount != null" class="money-chip money-chip--saved">
            <span class="material-symbols-outlined" aria-hidden="true">paid</span>
            {{ item.status === "used" || item.status === "received" ? "Saved" : "Back" }}
            {{ item.expected_value || formatMoney(item.expected_amount) }}
          </span>
          <span class="tracker-card__dates">
            {{ item.status === "used" ? `Used ${item.signed_up_at}` : `Follow up ${item.follow_up_at}` }}
          </span>
        </p>

        <p v-if="item.notes" class="tracker-card__notes">{{ notesPreview(item.notes) }}</p>

        <p v-if="item.thread_url || threadActivity(item)" class="tracker-card__links">
          <a v-if="item.thread_url" :href="item.thread_url" target="_blank" rel="noopener noreferrer">
            <span class="material-symbols-outlined" aria-hidden="true">forum</span>
            Thread
          </a>
          <a v-if="item.offer_url" :href="item.offer_url" target="_blank" rel="noopener noreferrer">
            <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
            Offer
          </a>
          <span v-if="threadActivity(item)" class="tracker-card__activity">{{ threadActivity(item) }}</span>
        </p>

        <div class="tracker-card__actions">
          <button v-if="isOpen(item)" type="button" class="action action--good" @click="$emit('mark-received', item.id)">
            <span class="material-symbols-outlined" aria-hidden="true">check_circle</span>
            Received
          </button>
          <button v-if="isOpen(item)" type="button" class="action" @click="$emit('snooze', item.id, 14)">
            <span class="material-symbols-outlined" aria-hidden="true">snooze</span>
            Snooze +14d
          </button>
          <button v-if="isOpen(item)" type="button" class="action" :aria-label="`Download calendar reminder for ${item.title}`" @click="downloadIcs(item)">
            <span class="material-symbols-outlined" aria-hidden="true">event</span>
            .ics
          </button>
          <button type="button" class="action" @click="$emit('edit', item)">
            <span class="material-symbols-outlined" aria-hidden="true">edit</span>
            Edit
          </button>
          <button
            type="button"
            class="action action--danger"
            :aria-label="confirmingDelete === item.id ? `Confirm delete ${item.title}` : `Delete ${item.title}`"
            @click="requestDelete(item)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            {{ confirmingDelete === item.id ? "Confirm" : "Delete" }}
          </button>
        </div>
      </li>
    </ul>
    <p v-else class="tracker-empty">{{ emptyMessage }}</p>
  </dialog>
</template>

<style scoped>
.tracker-drawer {
  box-sizing: border-box;
  width: min(540px, 100vw);
  max-width: 100vw;
  height: 100dvh;
  max-height: 100dvh;
  margin: 0 0 0 auto;
  padding: 0;
  border: none;
  border-left: 1px solid var(--border-color-light);
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: -12px 0 40px var(--shadow-medium);
  overflow-y: auto;
}

.tracker-drawer[open] {
  display: flex;
  flex-direction: column;
  animation: drawer-in 0.22s ease-out;
}

.tracker-drawer:modal {
  overscroll-behavior: contain;
}

.tracker-drawer::backdrop {
  background: rgba(0, 0, 0, 0.45);
  overflow: hidden;
  overscroll-behavior: contain;
}

@keyframes drawer-in {
  from { transform: translateX(24px); opacity: 0; }
  to { transform: none; opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .tracker-drawer[open] {
    animation: none;
  }
}

.tracker-drawer__header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 8px;
  background: var(--bg-secondary);
}

.tracker-drawer__header h1 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 1.2rem;
}

.tracker-drawer__header h1 .material-symbols-outlined {
  color: var(--accent);
}

.tracker-drawer__header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.icon-btn {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.icon-btn:hover,
.icon-btn:focus-visible {
  background: var(--bg-primary);
  color: var(--text-primary);
}

.sync-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--border-color-light);
  border-radius: 999px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}

.sync-pill .material-symbols-outlined {
  font-size: 1rem;
}

.sync-pill--synced {
  color: var(--freshness-fresh);
}

.sync-pill--syncing {
  color: var(--freshness-active);
}

.sync-pill--error {
  color: var(--accent);
  border-color: var(--accent);
}

.tracker-drawer__sync-error {
  margin: 0 16px 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--accent-subtle);
  color: var(--accent);
  font-size: 0.8125rem;
}

.period-bar {
  display: flex;
  gap: 4px;
  margin: 0 16px 8px;
}

.period-pill {
  padding: 3px 9px;
  border: 1px solid var(--border-color-light);
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  cursor: pointer;
}

.period-pill[aria-pressed="true"] {
  border-color: var(--control-active-border);
  background: var(--control-active-bg);
  color: var(--text-primary);
}

.summary-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  margin: 0 16px 12px;
}

@media (max-width: 440px) {
  .summary-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.summary-strip__cell {
  padding: 8px 10px;
  border: 1px solid var(--border-color-light);
  border-radius: 10px;
  background: var(--bg-primary);
  min-width: 0;
}

.summary-strip__cell--alert {
  border-color: var(--accent);
  background: var(--accent-subtle);
}

.summary-strip__cell--saved dd {
  color: var(--freshness-fresh);
}

.summary-strip dt {
  font-size: 0.65rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.summary-strip dd {
  margin: 2px 0 0;
  font-size: 1rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.summary-strip__cell--alert dd {
  color: var(--accent);
}

.tracker-drawer__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 16px 10px;
  border-bottom: 1px solid var(--border-color-light);
}

.filter-tabs {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-primary);
  overflow-x: auto;
}

.filter-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.filter-tab[aria-pressed="true"] {
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 1px 3px var(--shadow-medium);
}

.filter-tab__count {
  min-width: 1.25em;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--border-color);
  font-size: 0.6875rem;
  text-align: center;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 7px 12px;
  border: 1px solid var(--border-color-light);
  border-radius: 10px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
}

.btn .material-symbols-outlined {
  font-size: 1.1rem;
}

.btn--primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--score-positive-text);
}

.btn--primary:hover {
  background: var(--accent-hover);
}

.tracker-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 12px 16px 24px;
  list-style: none;
}

.tracker-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--border-color-light);
  border-left: 4px solid var(--border-color-light);
  border-radius: 12px;
  background: var(--bg-primary);
}

.tracker-card--due {
  border-left-color: var(--accent);
}

.tracker-card--used {
  border-left-color: var(--freshness-fresh);
}

.tracker-card--closed {
  opacity: 0.75;
}

.tracker-card__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.tracker-card__heading {
  min-width: 0;
}

.tracker-card__title {
  margin: 0;
  font-size: 0.9375rem;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.tracker-card__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 4px 0 0;
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.tracker-card__dealer {
  font-weight: 600;
}

.type-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-subtle);
  color: var(--text-primary);
  font-size: 0.6875rem;
  font-weight: 600;
}

.due-badge {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
  white-space: nowrap;
}

.due-badge--due {
  background: var(--accent);
  color: var(--score-positive-text);
}

.due-badge--soon {
  background: color-mix(in srgb, var(--freshness-aging) 18%, transparent);
  color: var(--freshness-aging);
}

.due-badge--later {
  background: color-mix(in srgb, var(--freshness-active) 14%, transparent);
  color: var(--freshness-active);
}

.due-badge--done {
  background: color-mix(in srgb, var(--freshness-fresh) 16%, transparent);
  color: var(--freshness-fresh);
}

.due-badge--muted {
  background: var(--border-color);
  color: var(--text-secondary);
}

.tracker-card__money {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 0.8125rem;
}

.money-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.money-chip--spent {
  background: var(--bg-secondary);
  border: 1px solid var(--border-color-light);
  color: var(--text-primary);
}

.money-chip--saved {
  background: color-mix(in srgb, var(--freshness-fresh) 14%, transparent);
  color: var(--freshness-fresh);
}

.money-chip .material-symbols-outlined {
  font-size: 0.95rem;
}

.tracker-card__dates {
  margin: 0;
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--text-secondary);
}

.tracker-card__notes {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.tracker-card__links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 0;
  font-size: 0.8125rem;
}

.tracker-card__links a {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--link-color);
}

.tracker-card__links .material-symbols-outlined {
  font-size: 1rem;
}

.tracker-card__activity {
  color: var(--freshness-active);
  font-size: 0.75rem;
  font-weight: 600;
}

.tracker-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.action {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 5px 9px;
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.action:hover,
.action:focus-visible {
  border-color: var(--border-color-hover);
}

.action .material-symbols-outlined {
  font-size: 0.95rem;
}

.action--good {
  color: var(--freshness-fresh);
}

.action--danger {
  color: var(--danger);
}

.tracker-empty {
  margin: 28px 20px;
  text-align: center;
  font-size: 0.875rem;
  color: var(--text-secondary);
}
</style>
