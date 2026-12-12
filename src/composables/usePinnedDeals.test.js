import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeStorage(initial = {}) {
  const data = Object.assign(Object.create(null), initial);
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: (key) => { delete data[key]; },
  };
}

const STORAGE_KEY = "barfd-pinned-deals-v1";
const TOMBSTONE_KEY = "barfd-pinned-deals-deleted-v1";
const TOKEN_KEY = "barfd-sync-token";
const NOW = new Date("2026-12-12T12:00:00.000Z");

async function freshImport() {
  vi.resetModules();
  return import("./usePinnedDeals.js");
}

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function echoPut(_url, init) {
  return Promise.resolve(jsonResponse(200, { items: JSON.parse(init.body).items, syncAvailable: true }));
}

function storedPin(overrides = {}) {
  return {
    topic_id: "101",
    title: "Rogers 5G+ plan",
    dealer: "Rogers",
    thread_url: "https://forums.redflagdeals.com/rogers-101/",
    offer_url: "https://rogers.example/offer",
    score: 40,
    pinned_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

describe("usePinnedDeals", () => {
  let storage;
  let mod;

  beforeEach(async () => {
    storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    mod = await freshImport();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("validates and normalizes pin snapshots", () => {
    expect(mod.normalizePinnedDeal({ topic_id: 101, title: "  SSD deal  ", score: -2.6, offer_url: "javascript:bad" }, NOW)).toEqual({
      ok: true,
      value: {
        topic_id: "101",
        title: "SSD deal",
        score: -3,
        pinned_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      },
    });
    expect(mod.normalizePinnedDeal({ topic_id: "abc", title: "x" }).ok).toBe(false);
    expect(mod.normalizePinnedDeal({ topic_id: 101, title: "   " }).ok).toBe(false);
    expect(mod.normalizePinnedDeal(null).ok).toBe(false);
  });

  it("pins, updates in place, unpins, and clears locally", () => {
    const first = mod.pinDeal({ topic_id: 101, title: "Rogers 5G+", dealer: "Rogers", score: 40 }, NOW);
    expect(first.error).toBe("");
    expect(mod.isPinned(101)).toBe(true);
    expect(mod.pinnedCount.value).toBe(1);
    expect(JSON.parse(storage.getItem(STORAGE_KEY))).toHaveLength(1);

    // Re-pinning updates snapshot while preserving original pinned_at
    const later = new Date("2026-12-13T12:00:00.000Z");
    mod.pinDeal({ topic_id: "101", title: "Rogers 5G+ updated", score: 55 }, later);
    expect(mod.pinnedCount.value).toBe(1);
    expect(mod.getPinnedDeal(101)).toMatchObject({
      title: "Rogers 5G+ updated",
      score: 55,
      pinned_at: NOW.toISOString(),
      updated_at: later.toISOString(),
    });

    expect(mod.unpinDeal(101)).toBe(true);
    expect(mod.isPinned(101)).toBe(false);
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
    expect(JSON.parse(storage.getItem(TOMBSTONE_KEY))).toEqual(["101"]);

    // Re-pinning clears the tombstone so a subsequent sync does not drop it.
    mod.pinDeal({ topic_id: 101, title: "Back again" }, later);
    expect(storage.getItem(TOMBSTONE_KEY)).toBeNull();

    mod.pinDeal({ topic_id: 102, title: "Costco flyer" }, later);
    expect(mod.clearPinned()).toBe(true);
    expect(mod.pinnedCount.value).toBe(0);
    expect(JSON.parse(storage.getItem(TOMBSTONE_KEY)).sort()).toEqual(["101", "102"]);
    expect(mod.clearPinned()).toBe(false);
  });

  it("syncs with /api/pins, merging by updated_at and propagating unpins via tombstones", async () => {
    storage = makeStorage({
      [TOKEN_KEY]: "tok",
      [STORAGE_KEY]: JSON.stringify([
        storedPin({ topic_id: "101", title: "local newer", updated_at: "2026-12-12T10:00:00.000Z" }),
        storedPin({ topic_id: "102", title: "local older", updated_at: "2026-12-10T01:00:00.000Z" }),
      ]),
      [TOMBSTONE_KEY]: JSON.stringify(["103"]),
    });
    vi.stubGlobal("localStorage", storage);
    mod = await freshImport();

    const fetchMock = vi.fn((url, init = {}) => {
      if (!init.method || init.method === "GET") {
        return Promise.resolve(jsonResponse(200, {
          items: [
            storedPin({ topic_id: "101", title: "remote older", updated_at: "2026-12-11T00:00:00.000Z" }),
            storedPin({ topic_id: "102", title: "remote newer", updated_at: "2026-12-12T11:00:00.000Z" }),
            storedPin({ topic_id: "103", title: "deleted locally" }),
            storedPin({ topic_id: "104", title: "from MCP" }),
          ],
          syncAvailable: true,
        }));
      }
      return echoPut(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await mod.syncPinnedDeals("tok");
    expect(outcome).toEqual({ ok: true, mode: "synced" });
    expect(mod.pinSyncStatus.value).toBe("synced");
    expect(storage.getItem(TOMBSTONE_KEY)).toBeNull();
    const titles = Object.fromEntries(mod.pinnedDeals.value.map((item) => [item.topic_id, item.title]));
    expect(titles).toEqual({
      "101": "local newer",
      "102": "remote newer",
      "104": "from MCP",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).replace).toBe(true);
  });

  it("falls back quietly to local mode on 501 and surfaces errors on 401", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(501, { error: "not configured", syncAvailable: false })));
    const localResult = await mod.syncPinnedDeals("tok");
    expect(localResult.ok).toBe(true);
    expect(localResult.mode).toBe("local");
    expect(mod.pinSyncStatus.value).toBe("local");
    expect(mod.pinSyncError.value).toBe("");

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(401, { error: "Unauthorized", syncAvailable: true })));
    const denied = await mod.syncPinnedDeals("bad");
    expect(denied.ok).toBe(false);
    expect(mod.pinSyncStatus.value).toBe("error");
    expect(mod.pinSyncError.value).toContain("rejected");
  });

  it("reloads pins from localStorage after a settings restore", () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedPin({ topic_id: "500", title: "Restored pin" })]));
    mod.reloadPinnedDeals();
    expect(mod.isPinned("500")).toBe(true);
    expect(mod.getPinnedDeal("500").title).toBe("Restored pin");
  });
});
