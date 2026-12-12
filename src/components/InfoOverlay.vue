<template>
  <div class="info-overlay" v-if="visible" @click.self="closeOverlay">
    <div class="info-panel" role="dialog" aria-modal="true" aria-labelledby="info-overlay-title">
      <h2 id="info-overlay-title" class="brand">barfd</h2>
      <p class="tagline">Better Alternative RFD</p>
      <p class="credit">
        Forked from
        <a href="https://github.com/davegallant/rfd-fyi" target="_blank" rel="noopener noreferrer">davegallant/rfd-fyi</a>.
        Deals and threads come from RedFlagDeals.
      </p>
      <p class="version">{{ version }}</p>
      <h3>Keyboard Shortcuts</h3>
      <table class="shortcuts-table">
        <tbody>
          <tr>
            <td><kbd>/</kbd></td>
            <td>Filter deals (<code>#tag</code> filters by tag)</td>
          </tr>
          <tr>
            <td><kbd>j</kbd> / <kbd>k</kbd></td>
            <td>Select next / previous deal</td>
          </tr>
          <tr>
            <td><kbd>o</kbd> / <kbd>Enter</kbd></td>
            <td>Open the selected deal's thread</td>
          </tr>
          <tr>
            <td><kbd>p</kbd></td>
            <td>Pin or unpin the selected deal</td>
          </tr>
          <tr>
            <td><kbd>P</kbd></td>
            <td>Show only pinned deals</td>
          </tr>
          <tr>
            <td><kbd>t</kbd></td>
            <td>Log used deal or track follow-up</td>
          </tr>
          <tr>
            <td><kbd>a</kbd></td>
            <td>Archive or restore the selected deal</td>
          </tr>
          <tr>
            <td><kbd>b</kbd></td>
            <td>Open My deals &amp; follow-ups</td>
          </tr>
          <tr>
            <td><kbd>?</kbd></td>
            <td>Show this help</td>
          </tr>
          <tr>
            <td><kbd>r</kbd></td>
            <td>Refresh deals</td>
          </tr>
          <tr>
            <td><kbd>s</kbd></td>
            <td>Cycle sort method</td>
          </tr>
          <tr>
            <td><kbd>h</kbd></td>
            <td>Hide or show seen deals</td>
          </tr>
          <tr>
            <td><kbd>m</kbd></td>
            <td>Mark all shown deals as seen</td>
          </tr>
          <tr>
            <td><kbd>Esc</kbd></td>
            <td>Close this help, a menu or the merchant list, or clear the selection</td>
          </tr>
          <tr>
            <td><strong>Table headers</strong></td>
            <td>Sort by column</td>
          </tr>
          <tr>
            <td><strong>Status</strong></td>
            <td>Hot (discussing now) · Fresh ≤24h · Active ≤7d · Aging ≤30d · Stale &gt;30d</td>
          </tr>
        </tbody>
      </table>
      <p class="html-alt">
        Click <a href="/html">here</a> for an HTML-only site
      </p>
      <button class="close-button" @click="closeOverlay">Close</button>
    </div>
  </div>
</template>

<script>
export default {
  name: "InfoOverlay",
  props: {
    visible: {
      type: Boolean,
      required: true,
    },
  },
  data() {
    return {
      version: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev",
    };
  },
  methods: {
    closeOverlay() {
      this.$emit("close");
    },
  },
};
</script>

<style scoped>
.info-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.info-panel {
  background: var(--bg-secondary);
  color: var(--text-primary);
  border-radius: 8px;
  padding: 20px;
  max-width: 420px;
  width: 90%;
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  box-shadow: 0 4px 24px var(--shadow-medium);
  border: 1px solid var(--border-color-light);
  text-align: center;
}

.info-panel h2 {
  margin-top: 0;
}

.brand {
  margin: 0;
  font-size: 22px;
  letter-spacing: -0.01em;
}

.tagline {
  margin: 2px 0 10px;
  color: var(--text-secondary);
  font-size: 13px;
}

.credit {
  margin: 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.shortcuts-table kbd {
  display: inline-block;
  min-width: 1.4em;
  padding: 1px 5px;
  border: 1px solid var(--border-color-light);
  border-bottom-width: 2px;
  border-radius: 4px;
  background: var(--bg-input);
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  text-align: center;
}

.version {
  margin-top: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.html-alt {
  margin: 12px 0 0;
  font-size: 14px;
}

.info-panel .shortcuts-table {
  width: 100%;
  border-collapse: collapse;
  margin: 16px auto;
  text-align: left;
  padding-left: 40px;
  display: table;
  margin-left: auto;
  margin-right: auto;
}

.info-panel .shortcuts-table td {
  padding: 8px;
  text-align: left;
  vertical-align: middle;
  padding-left: clamp(8px, 6vw, 40px);
  padding-right: 20px;
}

.close-button {
  margin-top: 20px;
  padding: 10px 20px;
  background-color: var(--accent);
  color: var(--score-positive-text);
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-family: inherit;
  font-weight: 600;
  font-size: 14px;
  transition: background-color 0.2s ease;
}

.close-button:hover {
  background-color: var(--accent-hover);
}
</style>
