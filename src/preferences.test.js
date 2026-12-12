import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_UI_PREFERENCES,
  SYNC_TOKEN_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
  loadSyncToken,
  loadUiPreferences,
  persistSyncToken,
  persistUiPreferences,
} from "./preferences.js";

const NEW_DEFAULTS = {
  layoutWidth: "fluid",
  columns: { expires: true, tags: true, votes: true },
  showMcpInHeader: false,
  archiveOnTrack: true,
};

function createMemoryStorage() {
  const data = Object.create(null);
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
    removeItem: (key) => {
      delete data[key];
    },
    clear: () => {
      Object.keys(data).forEach((k) => delete data[k]);
    },
  };
}

describe("loadUiPreferences / persistUiPreferences", () => {
  let memory;

  beforeEach(() => {
    memory = createMemoryStorage();
    vi.stubGlobal("localStorage", memory);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists preferences to storage when values change", () => {
    persistUiPreferences({
      sortMethod: "title",
      theme: "dark",
    });

    expect(memory.getItem("sortMethod")).toBe("title");
    expect(memory.getItem("theme")).toBe("dark");
    expect(JSON.parse(memory.getItem(UI_PREFS_STORAGE_KEY))).toEqual({
      sortMethod: "title",
      theme: "dark",
      hideSeen: false,
      hideBadDeals: false,
      hiddenMerchants: [],
      ...NEW_DEFAULTS,
    });
  });

  it("restores preferences that were previously saved", () => {
    persistUiPreferences({
      sortMethod: "replies",
      theme: "light",
    });

    expect(loadUiPreferences()).toEqual({
      sortMethod: "replies",
      theme: "light",
      hideSeen: false,
      hideBadDeals: false,
      hiddenMerchants: [],
      ...NEW_DEFAULTS,
      syncToken: "",
    });
  });

  it("returns defaults when keys are missing and does not throw", () => {
    expect(loadUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it("falls back to legacy keys when the JSON blob is malformed", () => {
    memory.setItem("sortMethod", "views");
    memory.setItem("theme", "dark");
    memory.setItem(UI_PREFS_STORAGE_KEY, "{not valid json");

    expect(loadUiPreferences()).toEqual({
      sortMethod: "views",
      theme: "dark",
      hideSeen: false,
      hideBadDeals: false,
      hiddenMerchants: [],
      ...NEW_DEFAULTS,
      syncToken: "",
    });
  });

  it("uses defaults for malformed blob when legacy keys are also absent", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, "{not valid json");
    expect(loadUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it("ignores invalid values in storage and substitutes defaults", () => {
    memory.setItem("sortMethod", "nope");
    memory.setItem("theme", "infrared");

    expect(loadUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it("persists and restores hideSeen: true", () => {
    persistUiPreferences({ sortMethod: "score", theme: "auto", hideSeen: true });
    expect(loadUiPreferences().hideSeen).toBe(true);
  });

  it("persists a unique, trimmed merchant hide list", () => {
    persistUiPreferences({
      sortMethod: "score",
      theme: "auto",
      hideSeen: false,
      hiddenMerchants: [" Amazon ", "amazon", "Best Buy", ""],
    });

    expect(loadUiPreferences().hiddenMerchants).toEqual(["Amazon", "Best Buy"]);
  });

  it("ignores a malformed merchant hide list", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ hiddenMerchants: "Amazon" }));
    expect(loadUiPreferences().hiddenMerchants).toEqual([]);
  });

  it("treats non-boolean hideSeen in storage as false", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ sortMethod: "score", theme: "auto", hideSeen: "yes" }));
    expect(loadUiPreferences().hideSeen).toBe(false);
  });

  it("persists and restores hideBadDeals: true", () => {
    persistUiPreferences({ sortMethod: "score", theme: "auto", hideBadDeals: true });
    expect(loadUiPreferences().hideBadDeals).toBe(true);
  });

  it("restores every preference when bad-deal and merchant filters are both enabled", () => {
    persistUiPreferences({
      sortMethod: "views",
      theme: "dark",
      hideSeen: true,
      hideBadDeals: true,
      hiddenMerchants: ["Amazon"],
    });

    expect(loadUiPreferences()).toEqual({
      sortMethod: "views",
      theme: "dark",
      hideSeen: true,
      hideBadDeals: true,
      hiddenMerchants: ["Amazon"],
      ...NEW_DEFAULTS,
      syncToken: "",
    });
  });

  it("treats non-boolean hideBadDeals in storage as false", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ sortMethod: "score", theme: "auto", hideBadDeals: "yes" }));
    expect(loadUiPreferences().hideBadDeals).toBe(false);
  });

  it("defaults the new layout, column, and MCP preferences for older blobs", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ sortMethod: "views", theme: "dark" }));
    expect(loadUiPreferences()).toMatchObject({ sortMethod: "views", theme: "dark", ...NEW_DEFAULTS });
  });

  it("persists and restores layout width, columns, and the MCP header shortcut", () => {
    persistUiPreferences({
      ...DEFAULT_UI_PREFERENCES,
      layoutWidth: "compact",
      columns: { expires: false, tags: true, votes: false },
      showMcpInHeader: true,
    });

    expect(loadUiPreferences()).toMatchObject({
      layoutWidth: "compact",
      columns: { expires: false, tags: true, votes: false },
      showMcpInHeader: true,
    });
  });

  it("substitutes defaults for invalid layout, column, and MCP values", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({
      layoutWidth: "huge",
      columns: { expires: "no", tags: false, extra: true },
      showMcpInHeader: 1,
    }));

    const prefs = loadUiPreferences();
    expect(prefs.layoutWidth).toBe("fluid");
    expect(prefs.columns).toEqual({ expires: true, tags: false, votes: true });
    expect(prefs.showMcpInHeader).toBe(false);
  });

  it("treats a non-object columns value as all defaults", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ columns: ["expires"] }));
    expect(loadUiPreferences().columns).toEqual(NEW_DEFAULTS.columns);
  });

  it("stores the sync token under its own key and never in the preferences blob", () => {
    persistUiPreferences({ ...DEFAULT_UI_PREFERENCES, syncToken: "  secret-token " });

    expect(memory.getItem(SYNC_TOKEN_STORAGE_KEY)).toBe("secret-token");
    expect(memory.getItem(UI_PREFS_STORAGE_KEY)).not.toContain("secret-token");
    expect(JSON.parse(memory.getItem(UI_PREFS_STORAGE_KEY))).not.toHaveProperty("syncToken");
    expect(loadUiPreferences().syncToken).toBe("secret-token");
  });

  it("leaves the stored token alone when the caller passes no syncToken", () => {
    persistSyncToken("keep-me");
    persistUiPreferences({ sortMethod: "title", theme: "dark" });
    expect(loadSyncToken()).toBe("keep-me");
  });

  it("clears the token when an empty one is persisted", () => {
    persistSyncToken("abc");
    persistUiPreferences({ ...loadUiPreferences(), syncToken: "" });
    expect(memory.getItem(SYNC_TOKEN_STORAGE_KEY)).toBeNull();
    expect(loadSyncToken()).toBe("");
  });

  it("ignores a token smuggled into the preferences blob", () => {
    memory.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify({ syncToken: "from-blob" }));
    expect(loadUiPreferences().syncToken).toBe("");
  });

  it("persists archiveOnTrack and buzzing sort", () => {
    persistUiPreferences({ ...DEFAULT_UI_PREFERENCES, sortMethod: "buzzing", archiveOnTrack: false });
    expect(loadUiPreferences()).toMatchObject({ sortMethod: "buzzing", archiveOnTrack: false });
  });
});
