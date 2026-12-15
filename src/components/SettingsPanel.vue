<script>
import { normalizeSyncToken } from "../preferences.js";
import {
  DEFAULT_COLUMN_ORDER,
  DEFAULT_COLUMNS,
  TABLE_COLUMN_MAP,
  isColumnAutoHidden,
  normalizeColumnOrder,
  reorderColumns,
} from "../tableColumns.js";

const SNIPPET_TABS = [
  { key: "claude", label: "Claude Code" },
  { key: "codex", label: "Codex" },
  { key: "json", label: "Cursor / JSON" },
  { key: "antigravity", label: "Antigravity" },
];

const LAYOUT_OPTIONS = [
  { value: "compact", label: "Compact", hint: "1200px" },
  { value: "wide", label: "Wide", hint: "1600px" },
  { value: "fluid", label: "Fluid", hint: "Full" },
];

const SERVER_NAME = "barfd";

/** Reads a JSON-RPC message from a plain JSON or a streamable-HTTP (SSE) body. */
function parseRpcBody(text, contentType) {
  if (contentType.includes("text/event-stream")) {
    const data = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    for (const chunk of data) {
      try {
        const parsed = JSON.parse(chunk);
        if (parsed && (parsed.result || parsed.error)) return parsed;
      } catch {
        // keep scanning
      }
    }
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export default {
  name: "SettingsPanel",

  props: {
    visible: { type: Boolean, required: true },
    preferences: { type: Object, default: () => ({}) },
    syncToken: { type: String, default: "" },
    syncStatus: { type: String, default: "local" },
    syncError: { type: String, default: "" },
    hiddenMerchantsCount: { type: Number, default: 0 },
    viewportWidth: { type: Number, default: 1680 },
    focusToken: { type: Boolean, default: false },
  },

  emits: [
    "close",
    "update:preferences",
    "update:syncToken",
    "open-merchants",
    "export-settings",
    "import-settings",
  ],

  data() {
    return {
      snippetTabs: SNIPPET_TABS,
      layoutOptions: LAYOUT_OPTIONS,
      snippetTab: "claude",
      includeToken: true,
      showToken: false,
      tokenDraft: this.syncToken,
      tokenDirty: false,
      copied: "",
      copiedTimer: null,
      test: { state: "idle", message: "", tools: [] },
      pointerDownOutside: false,
      dragColumnKey: null,
      dragOverColumnKey: null,
    };
  },

  computed: {
    mcpUrl() {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      return `${origin}/mcp`;
    },
    token() {
      return normalizeSyncToken(this.tokenDraft);
    },
    snippetUsesToken() {
      return Boolean(this.token) && this.includeToken;
    },
    snippet() {
      const url = this.mcpUrl;
      const auth = this.snippetUsesToken ? `Bearer ${this.token}` : "";
      switch (this.snippetTab) {
        case "claude":
          return auth
            ? `claude mcp add --transport http ${SERVER_NAME} ${url} \\\n  --header "Authorization: ${auth}"`
            : `claude mcp add --transport http ${SERVER_NAME} ${url}`;
        case "codex":
          return [
            "# ~/.codex/config.toml",
            `[mcp_servers.${SERVER_NAME}]`,
            `url = "${url}"`,
            ...(auth ? [`http_headers = { "Authorization" = "${auth}" }`] : []),
          ].join("\n");
        case "antigravity":
          return JSON.stringify({
            mcpServers: {
              [SERVER_NAME]: { serverUrl: url, ...(auth ? { headers: { Authorization: auth } } : {}) },
            },
          }, null, 2);
        default:
          return JSON.stringify({
            mcpServers: {
              [SERVER_NAME]: { url, ...(auth ? { headers: { Authorization: auth } } : {}) },
            },
          }, null, 2);
      }
    },
    layoutWidth() {
      return this.preferences?.layoutWidth || "fluid";
    },
    columns() {
      return { ...DEFAULT_COLUMNS, ...this.preferences?.columns };
    },
    columnOrder() {
      return normalizeColumnOrder(this.preferences?.columnOrder);
    },
    pinnedColumns() {
      return Array.isArray(this.preferences?.pinnedColumns) ? this.preferences.pinnedColumns : [];
    },
    orderedColumnOptions() {
      return this.columnOrder.map((key) => {
        const col = TABLE_COLUMN_MAP[key];
        const enabled = !col.hideable || this.columns[key] !== false;
        const autoHidden = col.hideable && enabled && isColumnAutoHidden(key, this.viewportWidth, this.pinnedColumns);
        return {
          ...col,
          displayLabel: col.settingsLabel || col.label,
          enabled,
          autoHidden,
          checked: !col.hideable || (enabled && !autoHidden),
        };
      });
    },
    hasCustomColumns() {
      const orderChanged = this.columnOrder.some((key, i) => key !== DEFAULT_COLUMN_ORDER[i]);
      const visibilityChanged = Object.keys(DEFAULT_COLUMNS).some((key) => this.columns[key] === false);
      const widthsChanged = Object.keys(this.preferences?.columnWidths || {}).length > 0;
      const pinnedChanged = this.pinnedColumns.length > 0;
      return orderChanged || visibilityChanged || widthsChanged || pinnedChanged;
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
    syncToken(value) {
      this.tokenDraft = value;
      this.tokenDirty = false;
    },
  },

  mounted() {
    if (this.visible) this.open();
  },

  beforeUnmount() {
    this.detachLightDismissFallback();
    clearTimeout(this.copiedTimer);
  },

  methods: {
    open() {
      const dialog = this.$refs.dialogEl;
      if (!dialog || dialog.open) return;
      this.tokenDraft = this.syncToken;
      this.tokenDirty = false;
      this.showToken = false;
      this.test = { state: "idle", message: "", tools: [] };
      dialog.showModal();
      this.attachLightDismissFallback();
      if (this.focusToken) {
        this.$nextTick(() => {
          this.$refs.tokenInput?.focus?.();
          this.$refs.tokenInput?.scrollIntoView?.({ block: "center" });
        });
      }
    },

    onDialogClose() {
      this.detachLightDismissFallback();
      if (this.tokenDirty) this.commitToken();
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

    async copy(text, key) {
      try {
        await navigator.clipboard.writeText(text);
        this.copied = key;
      } catch {
        this.copied = `${key}-failed`;
      }
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => { this.copied = ""; }, 1800);
    },

    copyLabel(key, idle) {
      if (this.copied === key) return "Copied";
      if (this.copied === `${key}-failed`) return "Copy failed";
      return idle;
    },

    onTokenInput() {
      this.tokenDirty = true;
    },

    commitToken() {
      const cleaned = this.token;
      this.tokenDraft = cleaned;
      this.tokenDirty = false;
      if (cleaned !== normalizeSyncToken(this.syncToken)) {
        this.$emit("update:syncToken", cleaned);
      }
    },

    clearToken() {
      this.tokenDraft = "";
      this.tokenDirty = false;
      this.test = { state: "idle", message: "", tools: [] };
      this.$emit("update:syncToken", "");
    },

    updatePreference(patch) {
      this.$emit("update:preferences", { ...this.preferences, ...patch });
    },

    setColumn(option, enabled) {
      if (!option.hideable) return;
      const nextColumns = { ...this.columns, [option.key]: enabled };
      let nextPinned = this.pinnedColumns.filter((k) => k !== option.key);
      if (enabled && option.responsiveMaxWidth != null && this.viewportWidth <= option.responsiveMaxWidth) {
        nextPinned = [...nextPinned, option.key];
      }
      this.updatePreference({ columns: nextColumns, pinnedColumns: nextPinned });
    },

    moveColumn(key, delta) {
      const order = [...this.columnOrder];
      const index = order.indexOf(key);
      const target = index + delta;
      if (index === -1 || target < 0 || target >= order.length) return;
      const [moved] = order.splice(index, 1);
      order.splice(target, 0, moved);
      this.updatePreference({ columnOrder: order });
    },

    onColumnDragStart(key, event) {
      this.dragColumnKey = key;
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", key);
      }
    },

    onColumnDragOver(key, event) {
      if (!this.dragColumnKey || this.dragColumnKey === key) return;
      event.preventDefault();
      this.dragOverColumnKey = key;
    },

    onColumnDrop(targetKey, event) {
      event.preventDefault();
      const sourceKey = this.dragColumnKey || event.dataTransfer?.getData("text/plain");
      this.dragColumnKey = null;
      this.dragOverColumnKey = null;
      if (!sourceKey || sourceKey === targetKey) return;
      this.updatePreference({ columnOrder: reorderColumns(this.columnOrder, sourceKey, targetKey) });
    },

    onColumnDragEnd() {
      this.dragColumnKey = null;
      this.dragOverColumnKey = null;
    },

    resetColumns() {
      this.updatePreference({
        columns: { ...DEFAULT_COLUMNS },
        columnOrder: [...DEFAULT_COLUMN_ORDER],
        columnWidths: {},
        pinnedColumns: [],
      });
    },

    async testEndpoint() {
      this.test = { state: "running", message: "Contacting /mcp…", tools: [] };
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      try {
        const response = await fetch(this.mcpUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        });
        if (response.status === 401 || response.status === 403) {
          this.test = { state: "warn", message: `Endpoint is up but rejected the token (HTTP ${response.status}).`, tools: [] };
          return;
        }
        if (!response.ok) {
          this.test = { state: "fail", message: `Endpoint answered HTTP ${response.status}.`, tools: [] };
          return;
        }
        const body = parseRpcBody(await response.text(), response.headers.get("content-type") || "");
        if (!body) {
          this.test = { state: "fail", message: "Endpoint did not return a JSON-RPC response.", tools: [] };
          return;
        }
        if (body.error) {
          this.test = { state: "warn", message: `Endpoint is up but returned an error: ${body.error.message || body.error.code}.`, tools: [] };
          return;
        }
        const tools = (body.result?.tools || []).map((tool) => tool.name).filter(Boolean);

        // When a personal token is supplied, verify via GET /mcp discovery whether it was accepted,
        // because POST tools/list returns HTTP 200 with public tools even for a wrong token.
        if (this.token) {
          try {
            const discoveryResponse = await fetch(this.mcpUrl, {
              method: "GET",
              headers: { Accept: "application/json", Authorization: `Bearer ${this.token}` },
              cache: "no-store",
            });
            if (discoveryResponse.ok) {
              const info = await discoveryResponse.json().catch(() => null);
              if (info && typeof info.authenticated === "boolean") {
                if (info.personalToolsConfigured === false) {
                  this.test = {
                    state: "warn",
                    message: "Connected, but this server has no MCP_AUTH_TOKEN configured (sync is off).",
                    tools,
                  };
                  return;
                }
                if (!info.authenticated) {
                  this.test = {
                    state: "warn",
                    message: "Endpoint is up, but the personal token was rejected.",
                    tools,
                  };
                  return;
                }
                this.test = {
                  state: "ok",
                  message: `Connected · token accepted · ${tools.length} tool${tools.length === 1 ? "" : "s"} available.`,
                  tools,
                };
                return;
              }
            }
          } catch {
            // Fall through to the POST tools/list summary.
          }
        }

        this.test = tools.length
          ? { state: "ok", message: `Connected · ${tools.length} tool${tools.length === 1 ? "" : "s"} available.`, tools }
          : { state: "warn", message: "Connected, but the server listed no tools.", tools: [] };
      } catch (error) {
        this.test = { state: "fail", message: `Could not reach the endpoint: ${error?.message || "network error"}.`, tools: [] };
      }
    },

    importSettings(event) {
      const file = event.target.files?.[0];
      if (file) this.$emit("import-settings", file);
      event.target.value = "";
    },
  },
};
</script>

<template>
  <dialog
    ref="dialogEl"
    class="settings-dialog"
    closedby="any"
    aria-labelledby="settings-title"
    @close="onDialogClose"
  >
    <header class="settings-header">
      <h1 id="settings-title">
        <span class="material-symbols-outlined" aria-hidden="true">settings</span>
        Settings
      </h1>
      <button type="button" class="icon-btn" aria-label="Close" @click="$refs.dialogEl.close()">
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>

    <div class="settings-body">
      <section class="settings-section" aria-labelledby="settings-mcp-title">
        <h2 id="settings-mcp-title">
          <span class="material-symbols-outlined" aria-hidden="true">smart_toy</span>
          MCP / AI access
        </h2>
        <p class="section-description">
          Connect an AI assistant to live deals, search, pins, and your follow-up tracker.
        </p>

        <div class="url-row">
          <code class="url-row__value">{{ mcpUrl }}</code>
          <button type="button" class="btn" autofocus @click="copy(mcpUrl, 'url')">
            <span class="material-symbols-outlined" aria-hidden="true">content_copy</span>
            {{ copyLabel("url", "Copy URL") }}
          </button>
        </div>

        <div class="snippet">
          <div class="segmented" role="group" aria-label="Client config snippet">
            <button
              v-for="tab in snippetTabs"
              :key="tab.key"
              type="button"
              class="segmented__item"
              :aria-pressed="snippetTab === tab.key"
              @click="snippetTab = tab.key"
            >{{ tab.label }}</button>
          </div>
          <div class="snippet__code">
            <pre><code>{{ snippet }}</code></pre>
            <button type="button" class="btn btn--small snippet__copy" @click="copy(snippet, 'snippet')">
              {{ copyLabel("snippet", "Copy") }}
            </button>
          </div>
          <label v-if="token" class="check">
            <input v-model="includeToken" type="checkbox" />
            Include auth token in snippet
          </label>
        </div>

        <div class="test-row">
          <button type="button" class="btn" :disabled="test.state === 'running'" @click="testEndpoint">
            <span class="material-symbols-outlined" aria-hidden="true">network_check</span>
            Test endpoint
          </button>
          <p v-if="test.state !== 'idle'" class="test-status" :class="`test-status--${test.state}`" role="status">
            <span class="test-status__dot" aria-hidden="true"></span>
            {{ test.message }}
          </p>
        </div>
        <ul v-if="test.tools.length" class="tool-list" aria-label="Discovered tools">
          <li v-for="name in test.tools" :key="name"><code>{{ name }}</code></li>
        </ul>

        <label class="field">
          <span class="field__label">Personal token (optional)</span>
          <span class="token-row">
            <input
              ref="tokenInput"
              v-model="tokenDraft"
              type="text"
              name="barfd-sync-token"
              :class="{ 'token-input--masked': !showToken }"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              data-1p-ignore="true"
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              placeholder="Paste your sync token"
              @input="onTokenInput"
              @change="commitToken"
              @keydown.enter.prevent="commitToken"
            />
            <button
              type="button"
              class="icon-btn"
              :aria-label="showToken ? 'Hide token' : 'Show token'"
              :aria-pressed="showToken"
              @click="showToken = !showToken"
            >
              <span class="material-symbols-outlined" aria-hidden="true">{{ showToken ? "visibility_off" : "visibility" }}</span>
            </button>
            <button
              v-if="tokenDraft || syncToken"
              type="button"
              class="btn btn--small"
              aria-label="Clear sync token"
              @click="clearToken"
            >
              Clear
            </button>
          </span>
          <span v-if="syncStatus === 'error' && syncError" class="token-error" role="status">
            <span>{{ syncError }} Paste the raw <code>MCP_AUTH_TOKEN</code> value, or clear it to use local-only mode.</span>
          </span>
          <span class="field__hint">
            Unlocks KV-synced monitors, pinned deals, and deal-tracker sync across your devices. Stored only in
            this browser and never included in settings backups.
          </span>
        </label>
      </section>

      <section class="settings-section" aria-labelledby="settings-display-title">
        <h2 id="settings-display-title">
          <span class="material-symbols-outlined" aria-hidden="true">view_quilt</span>
          Display &amp; columns
        </h2>

        <div class="field">
          <span id="settings-width-label" class="field__label">Desktop width</span>
          <div class="segmented" role="radiogroup" aria-labelledby="settings-width-label">
            <label
              v-for="option in layoutOptions"
              :key="option.value"
              class="segmented__item"
              :class="{ 'segmented__item--active': layoutWidth === option.value }"
            >
              <input
                type="radio"
                name="layout-width"
                :value="option.value"
                :checked="layoutWidth === option.value"
                @change="updatePreference({ layoutWidth: option.value })"
              />
              {{ option.label }} <span class="segmented__hint">({{ option.hint }})</span>
            </label>
          </div>
        </div>

        <fieldset class="field">
          <div class="field__header">
            <legend class="field__label">Table columns (check to show, drag or use arrows to reorder)</legend>
            <button v-if="hasCustomColumns" type="button" class="btn btn--small" @click="resetColumns">
              Reset columns
            </button>
          </div>
          <ul class="column-order-list">
            <li
              v-for="(option, index) in orderedColumnOptions"
              :key="option.key"
              class="column-order-item"
              :class="{
                'column-order-item--dragging': dragColumnKey === option.key,
                'column-order-item--drag-over': dragOverColumnKey === option.key,
              }"
              draggable="true"
              @dragstart="onColumnDragStart(option.key, $event)"
              @dragover="onColumnDragOver(option.key, $event)"
              @drop="onColumnDrop(option.key, $event)"
              @dragend="onColumnDragEnd"
            >
              <span class="column-order-item__grip material-symbols-outlined" aria-hidden="true">drag_indicator</span>
              <label class="check column-order-item__check">
                <input
                  type="checkbox"
                  :checked="option.checked"
                  :disabled="!option.hideable"
                  @change="setColumn(option, $event.target.checked)"
                />
                <span>{{ option.displayLabel }}</span>
                <span v-if="!option.hideable" class="column-order-item__tag">Required</span>
                <span v-else-if="option.autoHidden" class="column-order-item__tag">Auto-hidden at this width</span>
              </label>
              <div class="column-order-item__arrows">
                <button
                  type="button"
                  class="icon-btn icon-btn--tiny"
                  :aria-label="`Move ${option.label} up`"
                  :disabled="index === 0"
                  @click="moveColumn(option.key, -1)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
                </button>
                <button
                  type="button"
                  class="icon-btn icon-btn--tiny"
                  :aria-label="`Move ${option.label} down`"
                  :disabled="index === orderedColumnOptions.length - 1"
                  @click="moveColumn(option.key, 1)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">arrow_downward</span>
                </button>
              </div>
            </li>
          </ul>
          <span class="field__hint">
            Tip: drag the right edge of any table header to resize columns (double-click to reset).
          </span>
        </fieldset>

        <label class="check">
          <input
            type="checkbox"
            :checked="Boolean(preferences.showMcpInHeader)"
            @change="updatePreference({ showMcpInHeader: $event.target.checked })"
          />
          Show MCP shortcut in the header
        </label>

        <button type="button" class="btn" @click="$emit('open-merchants')">
          <span class="material-symbols-outlined" aria-hidden="true">storefront</span>
          Manage hidden merchants ({{ hiddenMerchantsCount }})
        </button>
      </section>

      <section class="settings-section" aria-labelledby="settings-backup-title">
        <h2 id="settings-backup-title">
          <span class="material-symbols-outlined" aria-hidden="true">backup</span>
          Backup &amp; restore
        </h2>
        <p class="section-description">
          Export your display preferences, hidden merchants, seen deals, pinned deals, and tracked deals to a
          JSON file, or restore a backup. Your personal token is never exported.
        </p>
        <div class="actions-row">
          <button type="button" class="btn" @click="$emit('export-settings')">
            <span class="material-symbols-outlined" aria-hidden="true">download</span>
            Export settings
          </button>
          <label class="btn">
            <span class="material-symbols-outlined" aria-hidden="true">upload</span>
            Import settings
            <input type="file" accept="application/json,.json" @change="importSettings" />
          </label>
        </div>
      </section>
    </div>
  </dialog>
</template>

<style scoped>
.settings-dialog {
  width: min(620px, calc(100vw - 24px));
  max-height: min(90dvh, 960px);
  padding: 0;
  border: 1px solid var(--border-color-light);
  border-radius: 16px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 12px 40px var(--shadow-medium);
}

.settings-dialog[open] {
  display: flex;
  flex-direction: column;
}

.settings-dialog:modal {
  overscroll-behavior: contain;
}

.settings-dialog::backdrop {
  background: rgba(0, 0, 0, 0.5);
  overflow: hidden;
  overscroll-behavior: contain;
}

.settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px 8px;
}

.settings-header h1 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 1.25rem;
}

.settings-header h1 .material-symbols-outlined {
  color: var(--text-secondary);
}

.settings-body {
  padding: 0 20px 20px;
  overflow-y: auto;
}

.settings-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 0;
  border-bottom: 1px solid var(--border-color-light);
}

.settings-section:last-child {
  border-bottom: none;
}

.settings-section h2 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9375rem;
}

.settings-section h2 .material-symbols-outlined {
  font-size: 1.15rem;
  color: var(--accent);
}

.section-description {
  margin: -6px 0 0;
  font-size: 0.8125rem;
  color: var(--text-secondary);
}

.icon-btn {
  display: grid;
  place-items: center;
  flex-shrink: 0;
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

.icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.icon-btn--tiny {
  width: 26px;
  height: 26px;
}

.icon-btn--tiny .material-symbols-outlined {
  font-size: 16px;
}

.btn {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 5px;
  padding: 8px 12px;
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.btn:hover,
.btn:focus-visible {
  border-color: var(--border-color-hover);
}

.btn:disabled {
  opacity: 0.6;
  cursor: progress;
}

.btn .material-symbols-outlined {
  font-size: 1.05rem;
}

.btn--small {
  padding: 4px 9px;
  font-size: 0.75rem;
}

.url-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.url-row__value {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  background: var(--bg-input);
  font-size: 0.8125rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.snippet {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.segmented {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-primary);
  align-self: flex-start;
}

.segmented__item {
  padding: 6px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
}

.segmented__item input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.segmented__item[aria-pressed="true"],
.segmented__item--active {
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 1px 3px var(--shadow-medium);
}

.segmented__item:has(input:focus-visible) {
  outline: 2px solid var(--accent-ring);
}

.segmented__hint {
  font-weight: 400;
  color: var(--text-secondary);
}

.snippet__code {
  position: relative;
}

.snippet__code pre {
  margin: 0;
  padding: 12px 14px;
  padding-right: 72px;
  border: 1px solid var(--border-color-light);
  border-radius: 10px;
  background: var(--bg-input);
  font-size: 0.75rem;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre;
}

.snippet__copy {
  position: absolute;
  top: 8px;
  right: 8px;
}

.check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
  cursor: pointer;
}

.check input {
  accent-color: var(--accent);
}

.test-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.test-status {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 0.8125rem;
}

.test-status__dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--text-secondary);
}

.test-status--ok .test-status__dot {
  background: var(--freshness-fresh);
}

.test-status--warn .test-status__dot {
  background: var(--freshness-aging);
}

.test-status--fail .test-status__dot {
  background: var(--accent);
}

.test-status--running .test-status__dot {
  background: var(--freshness-active);
}

.tool-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tool-list code {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg-primary);
  font-size: 0.75rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: none;
}

.field__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.field__label {
  padding: 0;
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.field__hint {
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.token-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.token-row input {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.8125rem;
}

.token-input--masked {
  -webkit-text-security: disc;
}

.token-row input:focus-visible {
  outline: 2px solid var(--accent-ring);
  background: var(--bg-input-focus);
}

.token-error {
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--danger-subtle);
  color: var(--danger);
  font-size: 0.75rem;
  line-height: 1.4;
}

.column-order-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.column-order-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border-color-light);
  border-radius: 8px;
  background: var(--bg-primary);
}

.column-order-item--dragging {
  opacity: 0.45;
}

.column-order-item--drag-over {
  border-color: var(--accent);
  box-shadow: inset 0 2px 0 var(--accent);
}

.column-order-item__grip {
  font-size: 18px;
  color: var(--text-secondary);
  cursor: grab;
  user-select: none;
}

.column-order-item__check {
  flex: 1;
  min-width: 0;
}

.column-order-item__tag {
  font-size: 0.6875rem;
  color: var(--text-secondary);
  font-weight: 500;
}

.column-order-item__arrows {
  display: flex;
  align-items: center;
  gap: 2px;
}

.actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.actions-row input[type="file"] {
  display: none;
}

@media (max-width: 560px) {
  .url-row {
    flex-direction: column;
    align-items: stretch;
  }

  .url-row .btn {
    align-self: flex-start;
  }
}
</style>
