import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeStorage(initial = {}) {
  const data = Object.assign(Object.create(null), initial);
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: (key) => { delete data[key]; },
  };
}

const STORAGE_KEY = "barfd-tracked-deals-v1";
const TOMBSTONE_KEY = "barfd-tracked-deals-deleted-v1";
const TOKEN_KEY = "barfd-sync-token";

// Noon local time, so local-date arithmetic is unambiguous in any timezone.
const NOW = new Date(2026, 11, 9, 12, 0, 0);

async function freshImport() {
  vi.resetModules();
  return import("./useTrackedDeals.js");
}

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

/** Answers a PUT the way the server does: with the list it now stores. */
function echoPut(_url, init) {
  return Promise.resolve(jsonResponse(200, { items: JSON.parse(init.body).items, syncAvailable: true }));
}

function storedDeal(overrides = {}) {
  return {
    id: "a",
    title: "Rogers $75 bill credit",
    type: "bill_credit",
    expected_value: "$75 bill credit",
    expected_amount: 75,
    signed_up_at: "2026-11-01",
    follow_up_at: "2026-12-01",
    status: "waiting_payout",
    notes: "",
    created_at: "2026-11-01T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("useTrackedDeals pure helpers", () => {
  let mod;

  beforeEach(async () => {
    vi.stubGlobal("localStorage", makeStorage());
    mod = await freshImport();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["$75 bill credit", 75],
    ["$12.50 cashback", 12.5],
    ["Get $1,250.5 back", 1250.5],
    ["$ 40 CT Money", 40],
    ["50 dollars in points", 50],
    ["$50 CT Money then $25 more", 50],
    ["10% back", null],
    ["", null],
    [undefined, null],
  ])("parses %j as %j", (text, amount) => {
    expect(mod.parseExpectedAmount(text)).toBe(amount);
  });

  it("does date arithmetic across month and year boundaries", () => {
    expect(mod.addDaysIso("2026-12-20", 14)).toBe("2027-01-03");
    expect(mod.addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(mod.toIsoDate(NOW)).toBe("2026-12-09");
    expect(mod.daysUntil("2026-12-19", NOW)).toBe(10);
    expect(mod.daysUntil("2026-12-01", NOW)).toBe(-8);
    expect(mod.daysUntil("nope", NOW)).toBeNull();
  });

  it("validates ISO dates strictly", () => {
    expect(mod.isIsoDate("2026-02-29")).toBe(false);
    expect(mod.isIsoDate("2028-02-29")).toBe(true);
    expect(mod.isIsoDate("2026-1-01")).toBe(false);
    expect(mod.isIsoDate(20260101)).toBe(false);
  });

  it("fills defaults for a minimal item", () => {
    const result = mod.normalizeTrackedDeal({ title: "  Koodo promo  " }, NOW);
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({
      title: "Koodo promo",
      type: "other",
      expected_value: "",
      expected_amount: null,
      signed_up_at: "2026-12-09",
      follow_up_at: "2027-01-08",
      status: "waiting_payout",
      notes: "",
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(result.value.id).toEqual(expect.any(String));
    expect(result.value).not.toHaveProperty("deadline_at");
    expect(result.value).not.toHaveProperty("topic_id");
  });

  it("rejects items without a title or that are not objects", () => {
    expect(mod.normalizeTrackedDeal({ title: "   " }).ok).toBe(false);
    expect(mod.normalizeTrackedDeal(null).ok).toBe(false);
    expect(mod.normalizeTrackedDeal([]).ok).toBe(false);
  });

  it("prefers an explicit amount and sanitizes fields", () => {
    const { value } = mod.normalizeTrackedDeal({
      title: "PC Optimum",
      expected_value: "$75 bill credit",
      expected_amount: "$60",
      type: "bogus",
      status: "bogus",
      topic_id: 2701234,
      thread_url: "javascript:alert(1)",
      offer_url: "https://example.com/offer",
      deadline_at: "2026-13-40",
    }, NOW);

    expect(value.expected_amount).toBe(60);
    expect(value.type).toBe("other");
    expect(value.status).toBe("waiting_payout");
    expect(value.topic_id).toBe("2701234");
    expect(value).not.toHaveProperty("thread_url");
    expect(value.offer_url).toBe("https://example.com/offer");
    expect(value).not.toHaveProperty("deadline_at");
  });

  it("drops invalid entries and duplicate ids from a list", () => {
    const list = mod.normalizeTrackedDealList([storedDeal(), storedDeal({ title: "dupe" }), { id: "x" }, 7]);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("Rogers $75 bill credit");
    expect(mod.normalizeTrackedDealList("nope")).toEqual([]);
  });

  it("marks open items due on or after the follow-up or deadline date", () => {
    expect(mod.isTrackedDealDue(storedDeal({ follow_up_at: "2026-12-09" }), NOW)).toBe(true);
    expect(mod.isTrackedDealDue(storedDeal({ follow_up_at: "2026-12-10" }), NOW)).toBe(false);
    expect(mod.isTrackedDealDue(storedDeal({ follow_up_at: "2027-01-01", deadline_at: "2026-12-08" }), NOW)).toBe(true);
    expect(mod.isTrackedDealDue(storedDeal({ status: "in_progress", follow_up_at: "2026-12-01" }), NOW)).toBe(true);
    expect(mod.isTrackedDealDue(storedDeal({ status: "received", follow_up_at: "2026-12-01" }), NOW)).toBe(false);
    expect(mod.isTrackedDealDue(storedDeal({ status: "missed", follow_up_at: "2026-12-01" }), NOW)).toBe(false);
    expect(mod.isTrackedDealDue(null, NOW)).toBe(false);
  });

  it("summarizes counts and amounts including used deals and spend", () => {
    const summary = mod.summarizeTrackedDeals([
      storedDeal({ id: "1", follow_up_at: "2026-12-01", expected_amount: 75, spent_amount: 100 }),
      storedDeal({ id: "2", follow_up_at: "2027-01-01", status: "in_progress", expected_amount: 12.5 }),
      storedDeal({ id: "3", status: "received", expected_amount: 40, spent_amount: 25 }),
      storedDeal({ id: "4", status: "missed", expected_amount: 100 }),
      storedDeal({ id: "5", expected_amount: null, follow_up_at: "2027-01-01" }),
      storedDeal({ id: "6", status: "used", expected_amount: 30, spent_amount: 159.99 }),
    ], NOW);
    expect(summary).toEqual({
      total: 6,
      dueCount: 1,
      activeCount: 3,
      usedCount: 2,
      waitingAmount: 87.5,
      receivedAmount: 70,
      savedAmount: 70,
      spentAmount: 284.99,
    });
  });

  it("defaults follow_up_at to signed_up_at and preserves spent_amount for used deals", () => {
    const result = mod.normalizeTrackedDeal({
      title: "Costco SSD",
      status: "used",
      spent_amount: "$159.99",
      expected_amount: 40,
    }, NOW);
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({
      status: "used",
      signed_up_at: "2026-12-09",
      follow_up_at: "2026-12-09",
      spent_amount: 159.99,
      expected_amount: 40,
    });
    expect(mod.isTrackedDealDue(result.value, NOW)).toBe(false);
  });

  it("sorts open items first, soonest follow-up first", () => {
    const sorted = mod.sortTrackedDeals([
      storedDeal({ id: "late", follow_up_at: "2027-02-01" }),
      storedDeal({ id: "done", follow_up_at: "2026-01-01", status: "received" }),
      storedDeal({ id: "soon", follow_up_at: "2026-12-15" }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(["soon", "late", "done"]);
  });

  it("merges by id, newer updated_at wins, tombstones drop items from both sides", () => {
    const local = [
      storedDeal({ id: "a", title: "local newer", updated_at: "2026-12-05T00:00:00.000Z" }),
      storedDeal({ id: "b", title: "local older", updated_at: "2026-12-01T00:00:00.000Z" }),
      storedDeal({ id: "local-only" }),
    ];
    const remote = [
      storedDeal({ id: "a", title: "remote older", updated_at: "2026-12-02T00:00:00.000Z" }),
      storedDeal({ id: "b", title: "remote newer", updated_at: "2026-12-03T00:00:00.000Z" }),
      storedDeal({ id: "remote-only" }),
      storedDeal({ id: "deleted" }),
    ];
    const merged = mod.mergeTrackedDealLists(local, remote, new Set(["deleted"]));
    const byId = Object.fromEntries(merged.map((item) => [item.id, item.title]));
    expect(byId).toEqual({
      a: "local newer",
      b: "remote newer",
      "local-only": "Rogers $75 bill credit",
      "remote-only": "Rogers $75 bill credit",
    });
  });

  it("builds a valid RFC 5545 all-day reminder", () => {
    const ics = mod.buildTrackedDealIcs(storedDeal({
      id: "abc",
      title: "Rogers; promo, with \\ chars",
      dealer: "Rogers",
      thread_url: "https://forums.redflagdeals.com/rogers-2701234/",
      notes: "Line one\nLine two",
      follow_up_at: "2026-12-31",
    }), new Date(Date.UTC(2026, 11, 9, 15, 4, 5)));

    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/);
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain("UID:abc@barfd");
    expect(unfolded).toContain("DTSTAMP:20261209T150405Z");
    expect(unfolded).toContain("DTSTART;VALUE=DATE:20261231");
    expect(unfolded).toContain("DTEND;VALUE=DATE:20270101");
    expect(unfolded).toContain("SUMMARY:Follow up: Rogers\\; promo\\, with \\\\ chars ($75 bill credit)");
    expect(unfolded).toContain("Expected: $75 bill credit");
    expect(unfolded).toContain("Notes: Line one\\nLine two");
    expect(unfolded).toContain("URL:https://forums.redflagdeals.com/rogers-2701234/");
    expect(unfolded).toContain("BEGIN:VALARM");
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });

  it("makes a safe .ics filename", () => {
    expect(mod.trackedDealIcsFilename({ title: "Rogers: $75 Credit!" })).toBe("follow-up-rogers-75-credit.ics");
    expect(mod.trackedDealIcsFilename({ title: "!!!" })).toBe("follow-up-deal.ics");
  });
});

describe("useTrackedDeals state", () => {
  let storage;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("adds, persists, and looks up a deal by topic id", async () => {
    const mod = await freshImport();
    const { item, error } = mod.addTrackedDeal({
      topic_id: 2701234,
      title: "Rogers credit",
      expected_value: "$75 bill credit",
      type: "bill_credit",
    });

    expect(error).toBe("");
    expect(item.expected_amount).toBe(75);
    expect(item.follow_up_at).toBe("2027-01-08");
    expect(JSON.parse(storage.getItem(STORAGE_KEY))).toEqual([item]);
    expect(mod.isDealTracked(2701234)).toBe(true);
    expect(mod.isDealTracked("2701234")).toBe(true);
    expect(mod.getTrackedByTopicId("2701234")).toEqual(item);
    expect(mod.isDealTracked(1)).toBe(false);
    expect(mod.getTrackedByTopicId(null)).toBeNull();
  });

  it("ignores caller-supplied ids and timestamps on add", async () => {
    const mod = await freshImport();
    const { item } = mod.addTrackedDeal({ id: "mine", title: "x", created_at: "2020-01-01T00:00:00Z" });
    expect(item.id).not.toBe("mine");
    expect(item.created_at).toBe(NOW.toISOString());
  });

  it("falls back to a generated id when crypto.randomUUID is missing", async () => {
    vi.stubGlobal("crypto", {});
    const mod = await freshImport();
    const { item } = mod.addTrackedDeal({ title: "x" });
    expect(item.id).toMatch(/^td-/);
  });

  it("reports an error and stores nothing for an invalid add", async () => {
    const mod = await freshImport();
    expect(mod.addTrackedDeal({ title: "" })).toEqual({ item: null, error: "title is required" });
    expect(mod.trackedDeals.value).toEqual([]);
  });

  it("loads stored deals and survives corrupt storage", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    let mod = await freshImport();
    expect(mod.trackedDeals.value).toHaveLength(1);

    storage.setItem(STORAGE_KEY, "not-json");
    mod = await freshImport();
    expect(mod.trackedDeals.value).toEqual([]);
  });

  it("updates fields, bumps updated_at, and re-parses the amount when the reward text changes", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal({ dealer: "Rogers" })]));
    const mod = await freshImport();

    const { item } = mod.updateTrackedDeal("a", { expected_value: "$100 credit", dealer: "", notes: "called" });
    expect(item.expected_amount).toBe(100);
    expect(item.notes).toBe("called");
    expect(item).not.toHaveProperty("dealer");
    expect(item.updated_at).toBe(NOW.toISOString());
    expect(item.created_at).toBe("2026-11-01T10:00:00.000Z");
    expect(mod.updateTrackedDeal("missing", {}).error).toBe("tracked deal not found");
    expect(mod.updateTrackedDeal("a", { title: "" }).error).toBe("title is required");
  });

  it("snoozes from today when the follow-up has passed, otherwise from the follow-up date", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([
      storedDeal({ id: "past", follow_up_at: "2026-12-01" }),
      storedDeal({ id: "future", follow_up_at: "2026-12-20" }),
    ]));
    const mod = await freshImport();

    expect(mod.snoozeTrackedDeal("past").item.follow_up_at).toBe("2026-12-23");
    expect(mod.snoozeTrackedDeal("future", 30).item.follow_up_at).toBe("2027-01-19");
    expect(mod.snoozeTrackedDeal("nope").item).toBeNull();
  });

  it("marks received and updates the summary", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    const mod = await freshImport();
    expect(mod.trackedSummary.value).toMatchObject({ dueCount: 1, waitingAmount: 75, receivedAmount: 0 });

    mod.markTrackedReceived("a");
    expect(mod.trackedDeals.value[0].status).toBe("received");
    expect(mod.trackedSummary.value).toMatchObject({ dueCount: 0, activeCount: 0, waitingAmount: 0, receivedAmount: 75 });
  });

  it("deletes a deal and records a tombstone for the next sync", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    const mod = await freshImport();

    expect(mod.deleteTrackedDeal("a")).toBe(true);
    expect(mod.deleteTrackedDeal("a")).toBe(false);
    expect(mod.trackedDeals.value).toEqual([]);
    expect(JSON.parse(storage.getItem(TOMBSTONE_KEY))).toEqual(["a"]);
  });

  it("replaces the list on restore and reloads from storage", async () => {
    const mod = await freshImport();
    mod.replaceTrackedDeals([storedDeal({ id: "r1" }), { bad: true }]);
    expect(mod.trackedDeals.value.map((item) => item.id)).toEqual(["r1"]);

    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal({ id: "r2" })]));
    mod.reloadTrackedDeals();
    expect(mod.trackedDeals.value.map((item) => item.id)).toEqual(["r2"]);
  });

  it("does not call the server without a token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();
    mod.addTrackedDeal({ title: "x" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await mod.syncTrackedDeals("")).toEqual({ ok: true, mode: "local" });
    expect(mod.syncStatus.value).toBe("local");
  });
});

describe("syncTrackedDeals", () => {
  let storage;

  beforeEach(() => {
    storage = makeStorage({ [TOKEN_KEY]: "tok" });
    vi.stubGlobal("localStorage", storage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("merges with the server and PUTs the result with replace semantics", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([
      storedDeal({ id: "local", title: "local only" }),
      storedDeal({ id: "shared", title: "local newer", updated_at: "2026-12-05T00:00:00.000Z" }),
    ]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, {
        items: [
          storedDeal({ id: "shared", title: "server older", updated_at: "2026-12-01T00:00:00.000Z" }),
          storedDeal({ id: "server", title: "server only" }),
        ],
      }))
      .mockImplementationOnce(echoPut);
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();

    const result = await mod.syncTrackedDeals("tok");

    expect(result).toEqual({ ok: true, mode: "synced" });
    expect(mod.syncStatus.value).toBe("synced");
    expect(mod.lastSyncedAt.value).toEqual(expect.any(String));
    const [getUrl, getInit] = fetchMock.mock.calls[0];
    expect(getUrl).toBe("/api/tracker");
    expect(getInit.headers.Authorization).toBe("Bearer tok");
    const [, putInit] = fetchMock.mock.calls[1];
    expect(putInit.method).toBe("PUT");
    const body = JSON.parse(putInit.body);
    expect(body.replace).toBe(true);
    expect(body.items.map((item) => item.title).sort()).toEqual(["local newer", "local only", "server only"]);
    expect(mod.trackedDeals.value.map((item) => item.id).sort()).toEqual(["local", "server", "shared"]);
  });

  it("adopts the server's stored copy from the PUT response", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal({ title: "local" , updated_at: "2026-12-05T00:00:00.000Z" })]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [], syncAvailable: true }))
      .mockResolvedValueOnce(jsonResponse(200, { items: [storedDeal({ title: "as stored", updated_at: "2026-12-05T00:00:00.000Z" })], syncAvailable: true }));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();

    await mod.syncTrackedDeals("tok");
    expect(mod.trackedDeals.value.map((item) => item.title)).toEqual(["as stored"]);
    expect(JSON.parse(storage.getItem(STORAGE_KEY))[0].title).toBe("as stored");
  });

  it("shows the server's error text when the PUT is rejected", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [] }))
      .mockResolvedValueOnce(jsonResponse(400, { error: "items[0]: title is required" })));
    const mod = await freshImport();

    await mod.syncTrackedDeals("tok");
    expect(mod.syncError.value).toBe("Sync failed (HTTP 400): items[0]: title is required.");
    expect(mod.trackedDeals.value).toHaveLength(1);
  });

  it("accepts a bare array and skips the PUT when nothing changed", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, [storedDeal()]));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();

    expect(await mod.syncTrackedDeals("tok")).toEqual({ ok: true, mode: "synced" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pushes deletions and clears tombstones once the server accepts them", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [storedDeal()] }))
      .mockResolvedValueOnce(jsonResponse(204, null));
    vi.stubGlobal("fetch", fetchMock);
    storage.removeItem(TOKEN_KEY); // keep delete from starting a background sync
    const mod = await freshImport();
    mod.deleteTrackedDeal("a");

    await mod.syncTrackedDeals("tok");

    expect(JSON.parse(fetchMock.mock.calls[1][1].body).items).toEqual([]);
    expect(storage.getItem(TOMBSTONE_KEY)).toBeNull();
    expect(mod.trackedDeals.value).toEqual([]);
  });

  it("falls back to local-only mode on 501", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse(501, {})));
    const mod = await freshImport();
    const result = await mod.syncTrackedDeals("tok");
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("local");
    expect(mod.syncStatus.value).toBe("local");
    expect(mod.syncError.value).toBe("");
  });

  it("exposes an error on 401", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse(401, {})));
    const mod = await freshImport();
    const result = await mod.syncTrackedDeals("bad");
    expect(result.ok).toBe(false);
    expect(mod.syncStatus.value).toBe("error");
    expect(mod.syncError.value).toBe("Sync token was rejected.");
  });

  it("reports PUT failures, server errors, bad bodies, and network errors", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify([storedDeal()]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [] }))
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(500, {}))
      .mockResolvedValueOnce(jsonResponse(200, { nope: true }))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();

    await mod.syncTrackedDeals("tok");
    expect(mod.syncError.value).toBe("Sync token was rejected.");
    await mod.syncTrackedDeals("tok");
    expect(mod.syncError.value).toBe("Sync failed (HTTP 500).");
    await mod.syncTrackedDeals("tok");
    expect(mod.syncError.value).toBe("Sync failed: unexpected response from server.");
    await mod.syncTrackedDeals("tok");
    expect(mod.syncError.value).toBe("Sync failed: offline.");
    expect(mod.syncStatus.value).toBe("error");
    expect(mod.trackedDeals.value).toHaveLength(1);
  });

  it("starts a background sync after a change when a token is stored", async () => {
    const fetchMock = vi.fn((url, init) => (init?.method === "PUT"
      ? echoPut(url, init)
      : Promise.resolve(jsonResponse(200, { items: [] }))));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();

    mod.addTrackedDeal({ title: "x" });
    await vi.waitFor(() => expect(mod.syncStatus.value).toBe("synced"));
    expect(mod.trackedDeals.value.map((item) => item.title)).toEqual(["x"]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).items).toHaveLength(1);
  });

  it("queues a second sync instead of running two at once", async () => {
    let releaseGet;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseGet = () => resolve(jsonResponse(200, { items: [] })); }))
      .mockImplementation((url, init) => (init?.method === "PUT" ? echoPut(url, init) : Promise.resolve(jsonResponse(200, { items: [] }))));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await freshImport();

    const first = mod.syncTrackedDeals("tok");
    mod.addTrackedDeal({ title: "added mid-sync" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    releaseGet();
    await first;
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    expect(mod.trackedDeals.value.map((item) => item.title)).toEqual(["added mid-sync"]);
  });
});
