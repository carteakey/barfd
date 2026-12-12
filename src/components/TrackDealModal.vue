<script>
import {
  TRACKED_DEAL_TYPES,
  TRACKED_DEAL_TYPE_LABELS,
  addDaysIso,
  parseExpectedAmount,
  toIsoDate,
} from "../composables/useTrackedDeals.js";

const FOLLOW_UP_CHIPS = [14, 30, 60, 90];

function emptyForm() {
  const today = toIsoDate();
  return {
    id: "",
    topic_id: "",
    title: "",
    dealer: "",
    thread_url: "",
    offer_url: "",
    type: "other",
    expected_value: "",
    expected_amount: "",
    spent_amount: "",
    signed_up_at: today,
    follow_up_at: addDaysIso(today, 30),
    deadline_at: "",
    status: "used",
    notes: "",
  };
}

/** Parses a clean dollar input like "40", "$40", or "12.50"; returns null when mixed with text. */
function parsePlainMoney(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  if (!/^\$?\s*\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$|^\$?\s*\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const amount = Number(trimmed.replace(/[$,\s]/g, ""));
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) / 100 : null;
}

export default {
  name: "TrackDealModal",

  props: {
    visible: { type: Boolean, default: false },
    /** `{ topic_id, title, dealer, thread_url, offer_url, defaultMode? }` for a new item, or a stored item to edit. */
    prefill: { type: Object, default: null },
    /** Default state of "Archive from feed" when logging a deal from the feed. */
    archiveByDefault: { type: Boolean, default: true },
    /** Whether the target deal is currently pinned, so the archive checkbox copy is explicit. */
    isPinnedDeal: { type: Boolean, default: false },
  },

  emits: ["close", "save"],

  data() {
    return {
      form: emptyForm(),
      mode: "used",
      rewardInput: "",
      archiveAfterSave: true,
      showMore: false,
      error: "",
      followUpChips: FOLLOW_UP_CHIPS,
      typeOptions: TRACKED_DEAL_TYPES.map((value) => ({ value, label: TRACKED_DEAL_TYPE_LABELS[value] })),
      pointerDownOutside: false,
    };
  },

  computed: {
    isEditing() {
      return Boolean(this.prefill?.id);
    },
    hasPrefilledDeal() {
      return Boolean(this.prefill?.title) && !this.isEditing;
    },
    canArchiveFromFeed() {
      return Boolean(this.form.topic_id) && !this.isEditing;
    },
    heading() {
      if (this.isEditing) return "Edit deal";
      return this.mode === "used" ? "Log deal" : "Track follow-up";
    },
    submitLabel() {
      if (this.isEditing) return "Save changes";
      return this.mode === "used" ? "Log deal" : "Track follow-up";
    },
    parsedRewardAmount() {
      const plain = parsePlainMoney(this.rewardInput);
      return plain !== null ? plain : parseExpectedAmount(this.rewardInput);
    },
    statusOptions() {
      const options = [
        { value: "waiting_payout", label: "Waiting payout" },
        { value: "in_progress", label: "In progress" },
      ];
      if (this.isEditing) {
        options.push(
          { value: "used", label: "Used" },
          { value: "received", label: "Received" },
          { value: "missed", label: "Missed" },
        );
      }
      return options;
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
    resetForm() {
      const base = emptyForm();
      const source = this.prefill || {};
      for (const key of Object.keys(base)) {
        const value = source[key];
        if (value !== undefined && value !== null) base[key] = String(value);
      }
      if (source.expected_amount == null) base.expected_amount = "";
      if (source.spent_amount == null) base.spent_amount = "";

      if (source.id) {
        this.mode = source.status === "used" ? "used" : "follow_up";
      } else {
        this.mode = source.defaultMode === "follow_up" ? "follow_up" : "used";
        base.status = this.mode === "used" ? "used" : "waiting_payout";
        if (this.mode === "follow_up" && !source.type) base.type = "cashback";
      }

      if (source.expected_value) {
        this.rewardInput = String(source.expected_value);
      } else if (source.expected_amount != null) {
        this.rewardInput = String(source.expected_amount);
      } else {
        this.rewardInput = "";
      }

      this.archiveAfterSave = this.archiveByDefault;
      this.showMore = false;
      this.form = base;
      this.error = "";
    },

    setMode(nextMode) {
      if (this.mode === nextMode) return;
      this.mode = nextMode;
      if (nextMode === "used") {
        this.form.status = "used";
      } else {
        if (this.form.status === "used") this.form.status = "waiting_payout";
        if (!this.form.follow_up_at || this.form.follow_up_at === this.form.signed_up_at) {
          this.form.follow_up_at = addDaysIso(this.form.signed_up_at || toIsoDate(), 30);
        }
        if (this.form.type === "other" && !this.isEditing) this.form.type = "cashback";
      }
    },

    open() {
      this.resetForm();
      const dialog = this.$refs.dialogEl;
      if (!dialog || dialog.open) return;
      dialog.showModal();
      this.attachLightDismissFallback();
      this.$nextTick(() => {
        const focusEl = this.hasPrefilledDeal ? this.$refs.spentInput : this.$refs.titleInput;
        focusEl?.focus?.();
      });
    },

    onDialogClose() {
      this.detachLightDismissFallback();
      if (this.$refs.dialogEl?.contains(document.activeElement)) {
        document.activeElement?.blur?.();
      }
      if (this.visible) this.$emit("close");
    },

    // Safari lacks `closedby="any"`; emulate light dismiss by tracking a press
    // that both starts and ends outside the dialog box.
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

    setFollowUp(days) {
      this.form.follow_up_at = addDaysIso(this.form.signed_up_at || toIsoDate(), days);
    },

    isChipActive(days) {
      return this.form.follow_up_at === addDaysIso(this.form.signed_up_at || toIsoDate(), days);
    },

    submit() {
      const title = this.form.title.trim();
      if (!title) {
        this.error = "Give the deal a title.";
        return;
      }

      const spentText = String(this.form.spent_amount).trim();
      let spentAmount = null;
      if (spentText !== "") {
        spentAmount = Number(spentText.replace(/[$,\s]/g, ""));
        if (!Number.isFinite(spentAmount) || spentAmount < 0) {
          this.error = "Spent amount must be a non-negative number, or leave it blank.";
          return;
        }
      }

      const rewardRaw = this.rewardInput.trim();
      const plainReward = parsePlainMoney(rewardRaw);
      const overrideText = String(this.form.expected_amount).trim();
      let expectedValue = "";
      let expectedAmount = null;

      if (plainReward !== null) {
        expectedAmount = plainReward;
      } else if (rewardRaw !== "") {
        expectedValue = rewardRaw;
        expectedAmount = parseExpectedAmount(rewardRaw);
      }

      if (overrideText !== "") {
        const parsedOverride = Number(overrideText.replace(/[$,\s]/g, ""));
        if (!Number.isFinite(parsedOverride) || parsedOverride < 0) {
          this.error = "Amount must be a non-negative number, or leave it blank.";
          return;
        }
        // Only apply the advanced override if the user explicitly set a distinct number or non-numeric reward text.
        if (plainReward === null || parsedOverride !== plainReward) {
          expectedAmount = parsedOverride;
        }
      }

      const isUsed = this.mode === "used";
      if (!isUsed && !this.form.follow_up_at) {
        this.error = "Pick a follow-up date.";
        return;
      }

      const payload = {
        ...this.form,
        title,
        status: isUsed ? "used" : (this.form.status === "used" ? "waiting_payout" : this.form.status),
        follow_up_at: isUsed ? (this.form.signed_up_at || toIsoDate()) : this.form.follow_up_at,
        expected_value: expectedValue,
        expected_amount: expectedAmount,
        spent_amount: spentAmount,
      };
      if (!payload.id) delete payload.id;
      if (this.canArchiveFromFeed) {
        payload.archiveAfterSave = this.archiveAfterSave;
      }
      this.$emit("save", payload);
    },
  },
};
</script>

<template>
  <dialog
    ref="dialogEl"
    class="track-modal"
    closedby="any"
    aria-labelledby="track-modal-title"
    @close="onDialogClose"
  >
    <form class="track-modal__form" @submit.prevent="submit">
      <header class="track-modal__header">
        <h1 id="track-modal-title">
          <span class="material-symbols-outlined" aria-hidden="true">{{ mode === "used" ? "shopping_bag" : "bookmark_added" }}</span>
          {{ heading }}
        </h1>
        <button type="button" class="track-modal__close" aria-label="Close" @click="$refs.dialogEl.close()">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>

      <div class="track-modal__body">
        <div class="mode-switch" role="group" aria-label="Deal mode">
          <button
            type="button"
            class="mode-switch__btn"
            :aria-pressed="mode === 'used'"
            @click="setMode('used')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">check_circle</span>
            Used it
          </button>
          <button
            type="button"
            class="mode-switch__btn"
            :aria-pressed="mode === 'follow_up'"
            @click="setMode('follow_up')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">notifications_active</span>
            Follow up
          </button>
        </div>

        <div v-if="hasPrefilledDeal && !showMore" class="deal-preview">
          <p class="deal-preview__title">{{ form.title }}</p>
          <p v-if="form.dealer || form.thread_url" class="deal-preview__meta">
            <span v-if="form.dealer" class="deal-preview__dealer">{{ form.dealer }}</span>
            <a v-if="form.thread_url" :href="form.thread_url" target="_blank" rel="noopener noreferrer">
              <span class="material-symbols-outlined" aria-hidden="true">forum</span>
              RFD thread
            </a>
          </p>
        </div>

        <label v-else class="field">
          <span class="field__label">Deal</span>
          <input
            ref="titleInput"
            v-model="form.title"
            type="text"
            required
            maxlength="500"
            placeholder="Rogers 5G+ $75 bill credit"
          />
        </label>

        <div class="field-row">
          <label class="field">
            <span class="field__label">Spent ($)</span>
            <input
              ref="spentInput"
              v-model="form.spent_amount"
              type="text"
              inputmode="decimal"
              placeholder="Optional"
            />
          </label>
          <label class="field">
            <span class="field__label">{{ mode === "used" ? "Saved / back ($)" : "Expected back" }}</span>
            <input
              v-model="rewardInput"
              type="text"
              maxlength="500"
              :placeholder="mode === 'used' ? 'Optional (e.g. 40)' : '$75 bill credit or 75'"
            />
          </label>
        </div>

        <div v-if="mode === 'follow_up'" class="field">
          <span id="track-follow-up-label" class="field__label">Follow up on</span>
          <div class="chip-row" role="group" aria-labelledby="track-follow-up-label">
            <button
              v-for="days in followUpChips"
              :key="days"
              type="button"
              class="chip"
              :aria-pressed="isChipActive(days)"
              @click="setFollowUp(days)"
            >+{{ days }}d</button>
            <input v-model="form.follow_up_at" type="date" required aria-labelledby="track-follow-up-label" />
          </div>
        </div>

        <label v-if="canArchiveFromFeed" class="check-row">
          <input v-model="archiveAfterSave" type="checkbox" />
          <span>{{ isPinnedDeal ? "Archive & unpin from feed" : "Archive from feed" }}</span>
        </label>

        <details class="more-details" :open="showMore" @toggle="showMore = $event.target.open">
          <summary class="more-details__summary">
            <span class="material-symbols-outlined" aria-hidden="true">{{ showMore ? "expand_less" : "expand_more" }}</span>
            More details
          </summary>
          <div class="more-details__content">
            <div class="field-row">
              <label class="field">
                <span class="field__label">Dealer</span>
                <input v-model="form.dealer" type="text" maxlength="500" placeholder="Rogers" />
              </label>
              <label v-if="mode === 'follow_up' || isEditing" class="field">
                <span class="field__label">Status</span>
                <select v-model="form.status">
                  <option v-for="option in statusOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                </select>
              </label>
            </div>

            <fieldset class="field">
              <legend class="field__label">Type</legend>
              <div class="pill-group">
                <label
                  v-for="option in typeOptions"
                  :key="option.value"
                  class="pill"
                  :class="{ 'pill--active': form.type === option.value }"
                >
                  <input v-model="form.type" type="radio" name="track-type" :value="option.value" />
                  {{ option.label }}
                </label>
              </div>
            </fieldset>

            <div class="field-row">
              <label class="field">
                <span class="field__label">{{ mode === "used" ? "Used on" : "Signed up" }}</span>
                <input v-model="form.signed_up_at" type="date" />
              </label>
              <label v-if="mode === 'follow_up'" class="field">
                <span class="field__label">Deadline (optional)</span>
                <input v-model="form.deadline_at" type="date" />
              </label>
              <label v-else class="field">
                <span class="field__label">Exact saved ($)</span>
                <input
                  v-model="form.expected_amount"
                  type="text"
                  inputmode="decimal"
                  :placeholder="parsedRewardAmount != null ? String(parsedRewardAmount) : 'auto'"
                />
              </label>
            </div>

            <label class="field">
              <span class="field__label">Notes</span>
              <textarea v-model="form.notes" rows="2" maxlength="5000" placeholder="Promo code, rep name, receipt note…"></textarea>
            </label>
          </div>
        </details>

        <p v-if="error" class="track-modal__error" role="alert">{{ error }}</p>
      </div>

      <footer class="track-modal__footer">
        <button type="button" class="btn" @click="$refs.dialogEl.close()">Cancel</button>
        <button type="submit" class="btn btn--primary">{{ submitLabel }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.track-modal {
  width: min(500px, calc(100vw - 24px));
  max-height: min(90dvh, 880px);
  padding: 0;
  border: 1px solid var(--border-color-light);
  border-radius: 16px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 12px 40px var(--shadow-medium);
}

.track-modal[open] {
  display: flex;
  flex-direction: column;
}

.track-modal:modal {
  overscroll-behavior: contain;
}

.track-modal::backdrop {
  background: rgba(0, 0, 0, 0.5);
  overflow: hidden;
  overscroll-behavior: contain;
}

.track-modal__form {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}

.track-modal__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 8px;
}

.track-modal__header h1 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 1.15rem;
}

.track-modal__header h1 .material-symbols-outlined {
  color: var(--accent);
  font-size: 1.35rem;
}

.track-modal__close {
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

.track-modal__close:hover,
.track-modal__close:focus-visible {
  background: var(--bg-primary);
  color: var(--text-primary);
}

.track-modal__body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 6px 20px 16px;
  overflow-y: auto;
}

.mode-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-primary);
}

.mode-switch__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
}

.mode-switch__btn .material-symbols-outlined {
  font-size: 1.05rem;
}

.mode-switch__btn[aria-pressed="true"] {
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 1px 3px var(--shadow-medium);
}

.deal-preview {
  padding: 10px 12px;
  border: 1px solid var(--border-color-light);
  border-radius: 10px;
  background: var(--bg-primary);
}

.deal-preview__title {
  margin: 0;
  font-size: 0.9rem;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.deal-preview__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 4px 0 0;
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.deal-preview__dealer {
  font-weight: 600;
}

.deal-preview__meta a {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--link-color);
}

.deal-preview__meta .material-symbols-outlined {
  font-size: 0.95rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: none;
  flex: 1;
}

.field__label {
  padding: 0;
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.field-row {
  display: flex;
  gap: 10px;
}

.field input[type="text"],
.field input[type="date"],
.field select,
.field textarea,
.chip-row input[type="date"] {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.875rem;
}

.field textarea {
  resize: vertical;
}

.field input:focus-visible,
.field select:focus-visible,
.field textarea:focus-visible,
.chip-row input:focus-visible {
  outline: 2px solid var(--accent-ring);
  outline-offset: 1px;
  background: var(--bg-input-focus);
}

.pill-group,
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.chip-row input[type="date"] {
  width: auto;
  flex: 1 1 140px;
}

.pill,
.chip {
  padding: 5px 10px;
  border: 1px solid var(--border-color-light);
  border-radius: 999px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
}

.pill input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.pill:has(input:focus-visible),
.chip:focus-visible {
  outline: 2px solid var(--accent-ring);
  outline-offset: 1px;
}

.pill--active,
.chip[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent-subtle);
  color: var(--accent);
  font-weight: 600;
}

.check-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
  cursor: pointer;
  user-select: none;
}

.check-row input {
  accent-color: var(--accent);
}

.more-details {
  border-top: 1px solid var(--border-color-light);
  padding-top: 8px;
}

.more-details__summary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-secondary);
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  list-style: none;
}

.more-details__summary::-webkit-details-marker {
  display: none;
}

.more-details__summary:hover {
  color: var(--text-primary);
}

.more-details__summary .material-symbols-outlined {
  font-size: 1.1rem;
}

.more-details__content {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
}

.track-modal__error {
  margin: 0;
  color: var(--accent);
  font-size: 0.8125rem;
  font-weight: 600;
}

.track-modal__footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px 16px;
  border-top: 1px solid var(--border-color-light);
}

.btn {
  padding: 9px 16px;
  border: 1px solid var(--border-color-light);
  border-radius: 10px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
}

.btn--primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--score-positive-text);
}

.btn--primary:hover {
  background: var(--accent-hover);
}

@media (max-width: 500px) {
  .field-row {
    flex-direction: column;
  }
}
</style>
