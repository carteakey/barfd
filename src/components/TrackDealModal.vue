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
    type: "cashback",
    expected_value: "",
    expected_amount: "",
    signed_up_at: today,
    follow_up_at: addDaysIso(today, 30),
    deadline_at: "",
    status: "waiting_payout",
    notes: "",
  };
}

export default {
  name: "TrackDealModal",

  props: {
    visible: { type: Boolean, default: false },
    /** `{ topic_id, title, dealer, thread_url, offer_url }` for a new item, or a stored item to edit. */
    prefill: { type: Object, default: null },
  },

  emits: ["close", "save"],

  data() {
    return {
      form: emptyForm(),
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
    heading() {
      return this.isEditing ? "Edit tracked deal" : "Track this deal";
    },
    parsedAmount() {
      return parseExpectedAmount(this.form.expected_value);
    },
    statusOptions() {
      const options = [
        { value: "waiting_payout", label: "Waiting payout" },
        { value: "in_progress", label: "In progress" },
      ];
      if (this.isEditing) {
        options.push({ value: "received", label: "Received" }, { value: "missed", label: "Missed" });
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
      this.form = base;
      this.error = "";
    },

    open() {
      this.resetForm();
      const dialog = this.$refs.dialogEl;
      if (!dialog || dialog.open) return;
      dialog.showModal();
      this.attachLightDismissFallback();
    },

    onDialogClose() {
      this.detachLightDismissFallback();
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
      if (!this.form.follow_up_at) {
        this.error = "Pick a follow-up date.";
        return;
      }
      const amountText = String(this.form.expected_amount).trim();
      const payload = {
        ...this.form,
        title,
        expected_amount: amountText === "" ? null : Number(amountText.replace(/[$,\s]/g, "")),
      };
      if (payload.expected_amount !== null && !Number.isFinite(payload.expected_amount)) {
        this.error = "Amount must be a number, or leave it blank.";
        return;
      }
      if (!payload.id) delete payload.id;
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
          <span class="material-symbols-outlined" aria-hidden="true">bookmark_added</span>
          {{ heading }}
        </h1>
        <button type="button" class="track-modal__close" aria-label="Close" @click="$refs.dialogEl.close()">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>

      <div class="track-modal__body">
        <label class="field">
          <span class="field__label">Deal</span>
          <input v-model="form.title" type="text" required maxlength="500" autofocus placeholder="Rogers 5G+ $75 bill credit" />
        </label>

        <div class="field-row">
          <label class="field">
            <span class="field__label">Dealer</span>
            <input v-model="form.dealer" type="text" maxlength="500" placeholder="Rogers" />
          </label>
          <label class="field">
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
          <label class="field field--grow">
            <span class="field__label">Expected reward</span>
            <input v-model="form.expected_value" type="text" maxlength="500" placeholder="$75 bill credit" />
          </label>
          <label class="field field--amount">
            <span class="field__label">Amount ($)</span>
            <input
              v-model="form.expected_amount"
              type="text"
              inputmode="decimal"
              :placeholder="parsedAmount != null ? String(parsedAmount) : 'auto'"
            />
          </label>
        </div>

        <div class="field">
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

        <div class="field-row">
          <label class="field">
            <span class="field__label">Signed up</span>
            <input v-model="form.signed_up_at" type="date" />
          </label>
          <label class="field">
            <span class="field__label">Deadline (optional)</span>
            <input v-model="form.deadline_at" type="date" />
          </label>
        </div>

        <label class="field">
          <span class="field__label">Notes</span>
          <textarea v-model="form.notes" rows="3" maxlength="5000" placeholder="Promo code, rep name, what to say when you call…"></textarea>
        </label>

        <p v-if="form.thread_url" class="track-modal__thread">
          <span class="material-symbols-outlined" aria-hidden="true">forum</span>
          <a :href="form.thread_url" target="_blank" rel="noopener noreferrer">RFD thread</a>
        </p>

        <p v-if="error" class="track-modal__error" role="alert">{{ error }}</p>
      </div>

      <footer class="track-modal__footer">
        <button type="button" class="btn" @click="$refs.dialogEl.close()">Cancel</button>
        <button type="submit" class="btn btn--primary">{{ isEditing ? "Save changes" : "Track deal" }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.track-modal {
  width: min(560px, calc(100vw - 24px));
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
  font-size: 1.2rem;
}

.track-modal__header h1 .material-symbols-outlined {
  color: var(--accent);
  font-size: 1.4rem;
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
  gap: 14px;
  padding: 8px 20px 16px;
  overflow-y: auto;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: none;
  flex: 1;
}

.field--amount {
  flex: 0 0 110px;
}

.field__label {
  padding: 0;
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.field-row {
  display: flex;
  gap: 12px;
}

.field input[type="text"],
.field input[type="date"],
.field select,
.field textarea,
.chip-row input[type="date"] {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 11px;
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
  flex: 1 1 150px;
}

.pill,
.chip {
  padding: 6px 11px;
  border: 1px solid var(--border-color-light);
  border-radius: 999px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.8125rem;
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

.track-modal__thread {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8125rem;
}

.track-modal__thread .material-symbols-outlined {
  font-size: 1.1rem;
  color: var(--text-secondary);
}

.track-modal__thread a {
  color: var(--link-color);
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

@media (max-width: 560px) {
  .field-row {
    flex-direction: column;
  }

  .field--amount {
    flex: 1;
  }
}
</style>
