import { describe, expect, it } from "vitest";

import { PINNED_DEALS_STORAGE_KEY } from "./composables/usePinnedDeals.js";
import { TRACKED_DEALS_STORAGE_KEY } from "./composables/useTrackedDeals.js";

import {
  SETTINGS_STORAGE_KEYS,
  exportLocalStorageSettings,
  importLocalStorageSettings,
} from "./settingsTransfer.js";

function createMemoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (key) => (Object.hasOwn(data, key) ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: (key) => { delete data[key]; },
  };
}

describe("settings transfer", () => {
  it("exports every rfd-fyi localStorage setting without unrelated keys", () => {
    const storage = createMemoryStorage({
      sortMethod: "score",
      theme: "dark",
      "rfd-fyi-ui": '{"theme":"dark"}',
      "rfd-seen-deals": '{"123":123456}',
      unrelated: "leave out",
    });

    expect(JSON.parse(exportLocalStorageSettings(storage))).toEqual({
      version: 3,
      settings: {
        sortMethod: "score",
        theme: "dark",
        "rfd-fyi-ui": '{"theme":"dark"}',
        "rfd-seen-deals": '{"123":123456}',
      },
      trackedDeals: [],
      pinnedDeals: [],
    });
  });

  it("restores an export exactly while preserving unrelated storage", () => {
    const storage = createMemoryStorage({
      sortMethod: "title",
      theme: "light",
      "rfd-seen-deals": "old",
      unrelated: "keep me",
    });

    expect(importLocalStorageSettings(JSON.stringify({
      version: 1,
      settings: { theme: "dark", "rfd-fyi-ui": '{"theme":"dark"}' },
    }), storage)).toBe(true);

    expect(storage.getItem("sortMethod")).toBeNull();
    expect(storage.getItem("theme")).toBe("dark");
    expect(storage.getItem("rfd-fyi-ui")).toBe('{"theme":"dark"}');
    expect(storage.getItem("rfd-seen-deals")).toBeNull();
    expect(storage.getItem("unrelated")).toBe("keep me");
  });

  it("rejects invalid exports without changing storage", () => {
    const storage = createMemoryStorage({ theme: "light" });
    const before = SETTINGS_STORAGE_KEYS.map((key) => storage.getItem(key));

    expect(importLocalStorageSettings('{"version":1,"settings":{"theme":true}}', storage)).toBe(false);
    expect(importLocalStorageSettings('{"version":4,"settings":{}}', storage)).toBe(false);
    expect(importLocalStorageSettings('{"version":2,"settings":{},"trackedDeals":{}}', storage)).toBe(false);
    expect(importLocalStorageSettings('{"version":3,"settings":{},"pinnedDeals":{}}', storage)).toBe(false);
    expect(importLocalStorageSettings("not json", storage)).toBe(false);
    expect(importLocalStorageSettings('{"version":2,"settings":[]}', storage)).toBe(false);
    expect(SETTINGS_STORAGE_KEYS.map((key) => storage.getItem(key))).toEqual(before);
  });

  const deal = {
    id: "deal-1",
    topic_id: "2701234",
    title: "Rogers $75 bill credit",
    dealer: "Rogers",
    type: "bill_credit",
    expected_value: "$75 bill credit",
    expected_amount: 75,
    signed_up_at: "2026-11-01",
    follow_up_at: "2026-12-01",
    status: "waiting_payout",
    notes: "Call if missing",
    created_at: "2026-11-01T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
  };

  it("exports tracked deals and the new UI preferences but never the sync token", () => {
    const storage = createMemoryStorage({
      "rfd-fyi-ui": JSON.stringify({ layoutWidth: "wide", columns: { expires: false }, showMcpInHeader: true, syncToken: "leaked" }),
      "barfd-sync-token": "super-secret",
      [TRACKED_DEALS_STORAGE_KEY]: JSON.stringify([deal]),
    });

    const text = exportLocalStorageSettings(storage);
    expect(text).not.toContain("super-secret");
    expect(text).not.toContain("leaked");

    const exported = JSON.parse(text);
    expect(exported.trackedDeals).toEqual([deal]);
    expect(JSON.parse(exported.settings["rfd-fyi-ui"])).toEqual({
      layoutWidth: "wide",
      columns: { expires: false },
      showMcpInHeader: true,
    });
    expect(exported.settings).not.toHaveProperty("barfd-sync-token");
  });

  it("round-trips tracked deals through a version 2 export", () => {
    const source = createMemoryStorage({ theme: "dark", [TRACKED_DEALS_STORAGE_KEY]: JSON.stringify([deal]) });
    const target = createMemoryStorage({ [TRACKED_DEALS_STORAGE_KEY]: "[]", "barfd-sync-token": "keep" });

    expect(importLocalStorageSettings(exportLocalStorageSettings(source), target)).toBe(true);
    expect(JSON.parse(target.getItem(TRACKED_DEALS_STORAGE_KEY))).toEqual([deal]);
    expect(target.getItem("theme")).toBe("dark");
    expect(target.getItem("barfd-sync-token")).toBe("keep");
  });

  it("keeps existing tracked deals when restoring a version 1 backup", () => {
    const storage = createMemoryStorage({ [TRACKED_DEALS_STORAGE_KEY]: JSON.stringify([deal]) });

    expect(importLocalStorageSettings({ version: 1, settings: { theme: "light" } }, storage)).toBe(true);
    expect(storage.getItem("theme")).toBe("light");
    expect(JSON.parse(storage.getItem(TRACKED_DEALS_STORAGE_KEY))).toEqual([deal]);
  });

  it("clears tracked deals when a version 2 backup has none, and drops invalid entries", () => {
    const storage = createMemoryStorage({ [TRACKED_DEALS_STORAGE_KEY]: JSON.stringify([deal]) });
    expect(importLocalStorageSettings({ version: 2, settings: {}, trackedDeals: [] }, storage)).toBe(true);
    expect(storage.getItem(TRACKED_DEALS_STORAGE_KEY)).toBeNull();

    expect(importLocalStorageSettings({
      version: 2,
      settings: {},
      trackedDeals: [{ notes: "no title" }, deal, "junk"],
    }, storage)).toBe(true);
    expect(JSON.parse(storage.getItem(TRACKED_DEALS_STORAGE_KEY))).toEqual([deal]);
  });

  it("never imports a sync token, even one placed in the backup", () => {
    const storage = createMemoryStorage({ "barfd-sync-token": "mine" });
    expect(importLocalStorageSettings({
      version: 2,
      settings: { "rfd-fyi-ui": JSON.stringify({ theme: "dark", syncToken: "theirs" }), "barfd-sync-token": "theirs" },
      trackedDeals: [],
    }, storage)).toBe(true);

    expect(storage.getItem("barfd-sync-token")).toBe("mine");
    expect(storage.getItem("rfd-fyi-ui")).not.toContain("theirs");
  });

  const pin = {
    topic_id: "101",
    title: "Samsung 990 Pro 2TB SSD",
    dealer: "Amazon",
    thread_url: "https://forums.redflagdeals.com/samsung-101/",
    score: 42,
    pinned_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T10:00:00.000Z",
  };

  it("round-trips pinned deals through a version 3 export and keeps pins on version 2 restore", () => {
    const source = createMemoryStorage({
      theme: "dark",
      [PINNED_DEALS_STORAGE_KEY]: JSON.stringify([pin]),
    });
    const target = createMemoryStorage({ [PINNED_DEALS_STORAGE_KEY]: "[]" });

    expect(importLocalStorageSettings(exportLocalStorageSettings(source), target)).toBe(true);
    expect(JSON.parse(target.getItem(PINNED_DEALS_STORAGE_KEY))).toEqual([pin]);

    // A version 2 backup predates pinnedDeals and leaves them untouched.
    expect(importLocalStorageSettings({ version: 2, settings: { theme: "light" }, trackedDeals: [] }, target)).toBe(true);
    expect(JSON.parse(target.getItem(PINNED_DEALS_STORAGE_KEY))).toEqual([pin]);

    // A version 3 backup with empty pinnedDeals clears them, and invalid entries are dropped.
    expect(importLocalStorageSettings({ version: 3, settings: {}, trackedDeals: [], pinnedDeals: [] }, target)).toBe(true);
    expect(target.getItem(PINNED_DEALS_STORAGE_KEY)).toBeNull();

    expect(importLocalStorageSettings({
      version: 3,
      settings: {},
      trackedDeals: [],
      pinnedDeals: [{ title: "no id" }, pin, "junk"],
    }, target)).toBe(true);
    expect(JSON.parse(target.getItem(PINNED_DEALS_STORAGE_KEY))).toEqual([pin]);
  });
});
