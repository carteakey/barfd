<script>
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

const COLUMN_OPTIONS = [
  { key: "expires", label: "Expires" },
  { key: "tags", label: "Tags (AI enrichment)" },
  { key: "votes", label: "Vote breakdown" },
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
    hiddenMerchantsCount: { type: Number, default: 0 },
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
      columnOptions: COLUMN_OPTIONS,
      snippetTab: "claude",
      includeToken: true,
      showToken: false,
      tokenDraft: this.syncToken,
      copied: "",
      copiedTimer: null,
      test: { state: "idle", message: "", tools: [] },
      pointerDownOutside: false,
    };
  },

  computed: {
    mcpUrl() {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      return `${origin}/mcp`;
    },
    token() {
      return this.tokenDraft.trim();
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
      return { expires: true, tags: true, votes: true, ...this.preferences?.columns };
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
      this.showToken = false;
      this.test = { state: "idle", message: "", tools: [] };
      dialog.showModal();
      this.attachLightDismissFallback();
    },

    onDialogClose() {
      this.detachLightDismissFallback();
      this.commitToken();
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

    commitToken() {
      if (this.token !== this.syncToken.trim()) this.$emit("update:syncToken", this.token);
    },

    updatePreference(patch) {
      this.$emit("update:preferences", { ...this.preferences, ...patch });
    },

    setColumn(key, enabled) {
      this.updatePreference({ columns: { ...this.columns, [key]: enabled } });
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
              v-model="tokenDraft"
              :type="showToken ? 'text' : 'password'"
              autocomplete="off"
              spellcheck="false"
              placeholder="Paste your sync token"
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
          <legend class="field__label">Wide-desktop columns</legend>
          <label v-for="option in columnOptions" :key="option.key" class="check">
            <input
              type="checkbox"
              :checked="columns[option.key]"
              @change="setColumn(option.key, $event.target.checked)"
            />
            {{ option.label }}
          </label>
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

.token-row input:focus-visible {
  outline: 2px solid var(--accent-ring);
  background: var(--bg-input-focus);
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
