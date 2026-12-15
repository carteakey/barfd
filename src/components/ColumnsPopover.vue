<script>
import {
  DEFAULT_COLUMN_ORDER,
  DEFAULT_COLUMNS,
  TABLE_COLUMN_MAP,
  isColumnAutoHidden,
  normalizeColumnOrder,
  reorderColumns,
} from "../tableColumns.js";

export default {
  name: "ColumnsPopover",

  props: {
    open: { type: Boolean, required: true },
    columns: { type: Object, required: true },
    columnOrder: { type: Array, required: true },
    columnWidths: { type: Object, default: () => ({}) },
    pinnedColumns: { type: Array, default: () => [] },
    viewportWidth: { type: Number, default: 1680 },
    hasTags: { type: Boolean, default: true },
  },

  emits: ["toggle", "update-column", "reorder", "reset"],

  data() {
    return {
      dragKey: null,
      dragOverKey: null,
    };
  },

  computed: {
    orderedOrder() {
      return normalizeColumnOrder(this.columnOrder);
    },
    orderedItems() {
      return this.orderedOrder.map((key) => {
        const col = TABLE_COLUMN_MAP[key];
        const enabled = !col.hideable || this.columns[key] !== false;
        const autoHidden = col.hideable && enabled && isColumnAutoHidden(key, this.viewportWidth, this.pinnedColumns);
        const customWidth = this.columnWidths?.[key] ?? null;
        return {
          ...col,
          enabled,
          autoHidden,
          checked: !col.hideable || (enabled && !autoHidden),
          customWidth,
          emptyTags: key === "tags" && !this.hasTags,
        };
      });
    },
    visibleCount() {
      return this.orderedItems.filter((item) => item.checked && !item.emptyTags).length;
    },
    hasCustomizations() {
      const orderChanged = this.orderedOrder.some((key, i) => key !== DEFAULT_COLUMN_ORDER[i]);
      const visibilityChanged = Object.keys(DEFAULT_COLUMNS).some((key) => this.columns[key] === false);
      const widthsChanged = Object.keys(this.columnWidths || {}).length > 0;
      const pinnedChanged = (this.pinnedColumns || []).length > 0;
      return orderChanged || visibilityChanged || widthsChanged || pinnedChanged;
    },
  },

  methods: {
    onToggleColumn(item, checked) {
      if (!item.hideable) return;
      this.$emit("update-column", { key: item.key, enabled: checked });
    },

    move(key, delta) {
      const order = [...this.orderedOrder];
      const index = order.indexOf(key);
      const target = index + delta;
      if (index === -1 || target < 0 || target >= order.length) return;
      const [moved] = order.splice(index, 1);
      order.splice(target, 0, moved);
      this.$emit("reorder", order);
    },

    onDragStart(key, event) {
      this.dragKey = key;
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", key);
      }
    },

    onDragOver(key, event) {
      if (!this.dragKey || this.dragKey === key) return;
      event.preventDefault();
      this.dragOverKey = key;
    },

    onDrop(targetKey, event) {
      event.preventDefault();
      const sourceKey = this.dragKey || event.dataTransfer?.getData("text/plain");
      this.dragKey = null;
      this.dragOverKey = null;
      if (!sourceKey || sourceKey === targetKey) return;
      this.$emit("reorder", reorderColumns(this.orderedOrder, sourceKey, targetKey));
    },

    onDragEnd() {
      this.dragKey = null;
      this.dragOverKey = null;
    },
  },
};
</script>

<template>
  <div class="columns-popover-wrapper">
    <button
      type="button"
      class="feed-status-bar__action feed-status-bar__columns-btn"
      :class="{ active: open || hasCustomizations }"
      :aria-expanded="open"
      aria-haspopup="true"
      title="Select, reorder, and reset table columns"
      @click.stop="$emit('toggle')"
    >
      <span class="material-symbols-outlined" aria-hidden="true">view_column</span>
      Columns ({{ visibleCount }})
    </button>

    <div v-if="open" class="columns-popover" role="region" aria-label="Table columns" @click.stop>
      <div class="columns-popover__header">
        <span class="columns-popover__title">Columns</span>
        <button
          v-if="hasCustomizations"
          type="button"
          class="columns-popover__reset"
          @click="$emit('reset')"
        >
          Reset
        </button>
      </div>

      <ul class="columns-popover__list">
        <li
          v-for="(item, index) in orderedItems"
          :key="item.key"
          class="columns-popover__item"
          :class="{
            'columns-popover__item--dragging': dragKey === item.key,
            'columns-popover__item--drag-over': dragOverKey === item.key,
          }"
          draggable="true"
          @dragstart="onDragStart(item.key, $event)"
          @dragover="onDragOver(item.key, $event)"
          @drop="onDrop(item.key, $event)"
          @dragend="onDragEnd"
        >
          <span class="columns-popover__grip material-symbols-outlined" aria-hidden="true">drag_indicator</span>
          <label class="columns-popover__label">
            <input
              type="checkbox"
              :checked="item.checked"
              :disabled="!item.hideable"
              @change="onToggleColumn(item, $event.target.checked)"
            />
            <span class="columns-popover__name">{{ item.label }}</span>
            <span v-if="item.customWidth" class="columns-popover__meta">{{ item.customWidth }}px</span>
            <span v-else-if="item.autoHidden" class="columns-popover__meta">auto-hidden</span>
          </label>
          <div class="columns-popover__arrows">
            <button
              type="button"
              class="columns-popover__arrow"
              :aria-label="`Move ${item.label} left`"
              :disabled="index === 0"
              @click="move(item.key, -1)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
            </button>
            <button
              type="button"
              class="columns-popover__arrow"
              :aria-label="`Move ${item.label} right`"
              :disabled="index === orderedItems.length - 1"
              @click="move(item.key, 1)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">arrow_downward</span>
            </button>
          </div>
        </li>
      </ul>

      <p class="columns-popover__hint">Drag header edges to resize · drag headers or use arrows to reorder</p>
    </div>
  </div>
</template>

<style scoped>
.columns-popover-wrapper {
  position: relative;
  display: inline-flex;
}

.feed-status-bar__columns-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.feed-status-bar__columns-btn .material-symbols-outlined {
  font-size: 14px;
}

.feed-status-bar__columns-btn.active {
  background-color: var(--control-active-bg);
  border-color: var(--control-active-border);
  color: var(--text-primary);
}

.columns-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 120;
  width: min(280px, calc(100vw - 24px));
  max-height: min(70dvh, 480px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-color-light);
  border-radius: 10px;
  background-color: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 8px 24px var(--shadow-medium);
  overflow: hidden;
}

.columns-popover__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-color-light);
}

.columns-popover__title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-secondary);
}

.columns-popover__reset {
  padding: 2px 8px;
  border: 1px solid var(--border-color-light);
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.columns-popover__reset:hover {
  border-color: var(--border-color-hover);
  color: var(--accent);
}

.columns-popover__list {
  margin: 0;
  padding: 6px;
  list-style: none;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.columns-popover__item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--bg-primary);
}

.columns-popover__item--dragging {
  opacity: 0.45;
}

.columns-popover__item--drag-over {
  border-color: var(--accent);
  box-shadow: inset 0 2px 0 var(--accent);
}

.columns-popover__grip {
  font-size: 16px;
  color: var(--text-secondary);
  cursor: grab;
  user-select: none;
}

.columns-popover__label {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
}

.columns-popover__label input {
  accent-color: var(--accent);
  flex-shrink: 0;
}

.columns-popover__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.columns-popover__meta {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.columns-popover__arrows {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}

.columns-popover__arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.columns-popover__arrow:hover:not(:disabled) {
  background: var(--bg-secondary);
  color: var(--text-primary);
}

.columns-popover__arrow:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.columns-popover__arrow .material-symbols-outlined {
  font-size: 15px;
}

.columns-popover__hint {
  margin: 0;
  padding: 6px 10px 8px;
  border-top: 1px solid var(--border-color-light);
  font-size: 10px;
  color: var(--text-secondary);
  line-height: 1.35;
}

@media (max-width: 768px) {
  .columns-popover-wrapper {
    display: none;
  }
}
</style>
