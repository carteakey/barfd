import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../_shared/topics";
import {
  MAX_TRACKED_DEALS,
  TRACKER_KEY,
  createTrackedDeal,
  isTrackedDealDue,
  mergeTrackedDeals,
  normalizeTrackedDeal,
  readTrackedDeals,
  summarizeTrackedDeals,
  updateTrackedDeal,
  type TrackedDeal,
} from "../_shared/tracker";
import {
  onRequestDelete,
  onRequestGet,
  onRequestOptions,
  onRequestPatch,
  onRequestPost,
  onRequestPut,
} from "./tracker";

const TOKEN = "tracker-token";
const NOW = new Date("2026-12-09T12:00:00Z");
const URL_BASE = "https://barfd.example/api/tracker";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function makeEnv(token: string | null = TOKEN, items?: unknown) {
  const store = new Map<string, string>();
  if (items !== undefined) store.set(TRACKER_KEY, typeof items === "string" ? items : JSON.stringify(items));
  const env: Env = {
    TOPICS_KV: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    },
    ...(token ? { MCP_AUTH_TOKEN: token } : {}),
  };
  return { env, store };
}

function request(method: string, { body, token = TOKEN, query = "" }: { body?: unknown; token?: string | null; query?: string } = {}) {
  return new Request(`${URL_BASE}${query}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined || method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

function stored(store: Map<string, string>): TrackedDeal[] {
  return JSON.parse(store.get(TRACKER_KEY) ?? "[]");
}

function deal(overrides: Partial<TrackedDeal> = {}): TrackedDeal {
  return {
    id: "deal-1",
    title: "Card sign-up bonus",
    type: "signup_bonus",
    expected_value: "$200",
    expected_amount: 200,
    signed_up_at: "2026-11-01",
    follow_up_at: "2026-12-01",
    status: "in_progress",
    notes: "",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

const HANDLERS = {
  GET: onRequestGet,
  POST: onRequestPost,
  PUT: onRequestPut,
  PATCH: onRequestPatch,
  DELETE: onRequestDelete,
} as const;

describe("/api/tracker auth", () => {
  it("answers OPTIONS with 204 and CORS headers", () => {
    const response = onRequestOptions();
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, PATCH, DELETE, OPTIONS");
    expect(response.headers.get("access-control-allow-headers")).toContain("Authorization");
  });

  it.each(Object.keys(HANDLERS))("%s returns 501 when sync is not configured", async (method) => {
    const { env, store } = makeEnv(null);
    const response = await HANDLERS[method as keyof typeof HANDLERS]({ request: request(method, { body: {} }), env });
    expect(response.status).toBe(501);
    await expect(response.json()).resolves.toEqual({ error: "Server sync not configured", syncAvailable: false });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(store.size).toBe(0);
  });

  it.each(Object.keys(HANDLERS).flatMap((method) => [[method, null], [method, "wrong-token"]]))(
    "%s returns 401 with token %j",
    async (method, token) => {
      const { env, store } = makeEnv(TOKEN, [deal()]);
      const before = store.get(TRACKER_KEY);
      const response = await HANDLERS[method as keyof typeof HANDLERS]({
        request: request(method, { body: { title: "x", follow_up_at: "2026-12-20" }, token: token as string | null, query: "?id=deal-1" }),
        env,
      });
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized", syncAvailable: true });
      expect(store.get(TRACKER_KEY)).toBe(before);
    },
  );

  it("does not accept a non-Bearer authorization scheme", async () => {
    const { env } = makeEnv();
    const response = await onRequestGet({
      request: new Request(URL_BASE, { headers: { authorization: `Basic ${TOKEN}` } }),
      env,
    });
    expect(response.status).toBe(401);
  });
});

describe("/api/tracker CRUD", () => {
  it("GET returns an empty list when nothing is stored", async () => {
    const { env } = makeEnv();
    const response = await onRequestGet({ request: request("GET"), env });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ items: [], syncAvailable: true });
  });

  it("GET drops unreadable stored data rather than failing", async () => {
    expect((await (await onRequestGet({ request: request("GET"), env: makeEnv(TOKEN, "{oops").env })).json()).items).toEqual([]);
    const mixed = makeEnv(TOKEN, [deal(), { id: "bad" }, "junk"]);
    const body = await (await onRequestGet({ request: request("GET"), env: mixed.env })).json();
    expect(body.items).toEqual([deal()]);
  });

  it("POST creates an item with defaults and server-owned fields", async () => {
    const { env, store } = makeEnv();
    const response = await onRequestPost({
      request: request("POST", {
        body: {
          id: "client-chosen",
          created_at: "1999-01-01T00:00:00Z",
          title: "  Rakuten 10% back  ",
          dealer: "Rakuten",
          offer_url: "https://rakuten.ca/x",
          type: "cashback",
          expected_amount: "12.345",
          follow_up_at: "2027-01-15",
          unknown_field: "ignored",
        },
      }),
      env,
    });
    expect(response.status).toBe(201);
    const { item } = await response.json();
    expect(item).toEqual({
      id: expect.any(String),
      title: "Rakuten 10% back",
      dealer: "Rakuten",
      offer_url: "https://rakuten.ca/x",
      type: "cashback",
      expected_value: "",
      expected_amount: 12.35,
      signed_up_at: "2026-12-09",
      follow_up_at: "2027-01-15",
      status: "in_progress",
      notes: "",
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(item.id).not.toBe("client-chosen");
    expect(stored(store)).toEqual([item]);
  });

  it("POST also accepts an { item } wrapper", async () => {
    const { env } = makeEnv();
    const response = await onRequestPost({ request: request("POST", { body: { item: { title: "x", follow_up_at: "2027-01-01" } } }), env });
    expect(response.status).toBe(201);
  });

  it.each([
    [{ follow_up_at: "2027-01-01" }, "title is required"],
    [{ title: "x" }, "follow_up_at must be a YYYY-MM-DD date"],
    [{ title: "x", follow_up_at: "2027-13-01" }, "follow_up_at must be a YYYY-MM-DD date"],
    [{ title: "x", follow_up_at: "2027-01-01", type: "loan" }, "type must be one of"],
    [{ title: "x", follow_up_at: "2027-01-01", status: "done" }, "status must be one of"],
    [{ title: "x", follow_up_at: "2027-01-01", expected_amount: -5 }, "expected_amount must be"],
    [{ title: "x", follow_up_at: "2027-01-01", offer_url: "javascript:alert(1)" }, "offer_url must be an http(s) URL"],
    [{ title: "x", follow_up_at: "2027-01-01", topic_id: "abc" }, "topic_id must be"],
    [{ title: "x".repeat(501), follow_up_at: "2027-01-01" }, "title must be at most"],
  ])("POST rejects %j", async (body, message) => {
    const { env, store } = makeEnv();
    const response = await onRequestPost({ request: request("POST", { body }), env });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(store.has(TRACKER_KEY)).toBe(false);
  });

  it.each([["{nope", "Invalid JSON body"], ["[1,2]", "Request body must be a JSON object"]])(
    "POST rejects body %j",
    async (body, message) => {
      const { env } = makeEnv();
      const response = await onRequestPost({ request: request("POST", { body }), env });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(message);
    },
  );

  it("POST refuses past the item cap", async () => {
    const items = Array.from({ length: MAX_TRACKED_DEALS }, (_, index) => deal({ id: `d${index}` }));
    const { env } = makeEnv(TOKEN, items);
    const response = await onRequestPost({ request: request("POST", { body: { title: "x", follow_up_at: "2027-01-01" } }), env });
    expect(response.status).toBe(400);
  });

  it("PATCH updates fields, clears optional ones and appends notes", async () => {
    const { env, store } = makeEnv(TOKEN, [deal({ deadline_at: "2027-02-01", notes: "Applied online" })]);
    const response = await onRequestPatch({
      request: request("PATCH", {
        body: { id: "deal-1", status: "waiting_payout", deadline_at: null, append_note: "Spend met", created_at: "x" },
      }),
      env,
    });
    expect(response.status).toBe(200);
    const { item } = await response.json();
    expect(item.status).toBe("waiting_payout");
    expect(item).not.toHaveProperty("deadline_at");
    expect(item.notes).toBe("Applied online\n[2026-12-09] Spend met");
    expect(item.created_at).toBe("2026-11-01T00:00:00.000Z");
    expect(item.updated_at).toBe(NOW.toISOString());
    expect(stored(store)).toEqual([item]);
  });

  it("PATCH validates id, existence and fields", async () => {
    const { env } = makeEnv(TOKEN, [deal()]);
    expect((await onRequestPatch({ request: request("PATCH", { body: { status: "received" } }), env })).status).toBe(400);
    expect((await onRequestPatch({ request: request("PATCH", { body: { id: "nope" } }), env })).status).toBe(404);
    expect((await onRequestPatch({ request: request("PATCH", { body: { id: "deal-1", follow_up_at: "soon" } }), env })).status).toBe(400);
  });

  it("DELETE removes by id", async () => {
    const { env, store } = makeEnv(TOKEN, [deal(), deal({ id: "deal-2" })]);
    const response = await onRequestDelete({ request: request("DELETE", { query: "?id=deal-1" }), env });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deleted: true });
    expect(stored(store).map((item) => item.id)).toEqual(["deal-2"]);

    expect((await onRequestDelete({ request: request("DELETE", { query: "?id=deal-1" }), env })).status).toBe(404);
    expect((await onRequestDelete({ request: request("DELETE"), env })).status).toBe(400);
  });

  it("PUT merges by id, newer updated_at winning, and keeps server-only items", async () => {
    const serverOnly = deal({ id: "from-mcp", title: "Created via MCP" });
    const serverNewer = deal({ id: "shared-a", title: "server newer", updated_at: "2026-12-05T00:00:00.000Z" });
    const serverOlder = deal({ id: "shared-b", title: "server older", updated_at: "2026-11-02T00:00:00.000Z" });
    const { env, store } = makeEnv(TOKEN, [serverOnly, serverNewer, serverOlder]);

    const response = await onRequestPut({
      request: request("PUT", {
        body: {
          items: [
            deal({ id: "shared-a", title: "browser stale", updated_at: "2026-12-01T00:00:00.000Z" }),
            deal({ id: "shared-b", title: "browser newer", updated_at: "2026-12-08T00:00:00.000Z" }),
            deal({ id: "browser-only", title: "New in browser" }),
          ],
        },
      }),
      env,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.syncAvailable).toBe(true);
    const titles = Object.fromEntries(body.items.map((item: TrackedDeal) => [item.id, item.title]));
    expect(titles).toEqual({
      "from-mcp": "Created via MCP",
      "shared-a": "server newer",
      "shared-b": "browser newer",
      "browser-only": "New in browser",
    });
    expect(stored(store)).toEqual(body.items);
  });

  it("PUT with replace: true makes the upload the whole list", async () => {
    const { env, store } = makeEnv(TOKEN, [deal({ id: "gone" })]);
    const response = await onRequestPut({ request: request("PUT", { body: { items: [deal({ id: "kept" })], replace: true } }), env });
    expect(response.status).toBe(200);
    expect(stored(store).map((item) => item.id)).toEqual(["kept"]);
  });

  it.each([
    [{}, "items must be an array"],
    [{ items: [deal(), deal()] }, "duplicate id"],
    [{ items: [deal({ id: "" })] }, "items[0]: id must be"],
    [{ items: [deal(), { ...deal({ id: "x" }), status: "nope" }] }, "items[1]: status must be"],
    [{ items: Array.from({ length: MAX_TRACKED_DEALS + 1 }, (_, index) => deal({ id: `d${index}` })) }, "at most"],
  ])("PUT rejects %#", async (body, message) => {
    const { env, store } = makeEnv(TOKEN, [deal({ id: "existing" })]);
    const before = store.get(TRACKER_KEY);
    const response = await onRequestPut({ request: request("PUT", { body }), env });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(store.get(TRACKER_KEY)).toBe(before);
  });
});

describe("tracker schema helpers", () => {
  it("createTrackedDeal normalizes numeric topic IDs and money strings", () => {
    const result = createTrackedDeal({ title: "x", follow_up_at: "2027-01-01", topic_id: 123, expected_amount: "$1,250.50" }, NOW);
    expect(result.ok && result.value).toMatchObject({ topic_id: "123", expected_amount: 1250.5 });
  });

  it("updateTrackedDeal starts notes with the appended line when empty", () => {
    const result = updateTrackedDeal(deal(), { append_note: "first" }, NOW);
    expect(result.ok && result.value.notes).toBe("[2026-12-09] first");
  });

  it("normalizeTrackedDeal fills missing timestamps from created_at", () => {
    const { updated_at: _u, ...withoutUpdated } = deal();
    const result = normalizeTrackedDeal(withoutUpdated, NOW);
    expect(result.ok && result.value.updated_at).toBe("2026-11-01T00:00:00.000Z");
  });

  it("isTrackedDealDue only counts open items whose follow-up date has arrived", () => {
    expect(isTrackedDealDue(deal({ follow_up_at: "2026-12-09" }), "2026-12-09")).toBe(true);
    expect(isTrackedDealDue(deal({ follow_up_at: "2026-12-10" }), "2026-12-09")).toBe(false);
    expect(isTrackedDealDue(deal({ status: "waiting_payout" }), "2026-12-09")).toBe(true);
    expect(isTrackedDealDue(deal({ status: "received" }), "2026-12-09")).toBe(false);
    expect(isTrackedDealDue(deal({ status: "missed" }), "2026-12-09")).toBe(false);
  });

  it("summarizeTrackedDeals totals pending, collected/saved, and spent amounts", () => {
    const summary = summarizeTrackedDeals([
      deal({ id: "a", expected_amount: 10.1, spent_amount: 50 }),
      deal({ id: "b", expected_amount: 20.2, status: "waiting_payout", follow_up_at: "2027-01-01" }),
      deal({ id: "c", expected_amount: 5, status: "received", spent_amount: 20 }),
      deal({ id: "d", expected_amount: 99, status: "missed" }),
      deal({ id: "e", expected_amount: null }),
      deal({ id: "f", expected_amount: 35, spent_amount: 120.5, status: "used" }),
    ], "2026-12-09");
    expect(summary).toEqual({
      total: 6,
      due: 2,
      used: 2,
      pending_amount: 30.3,
      collected_amount: 40,
      spent_amount: 190.5,
    });
  });

  it("createTrackedDeal allows used deals without follow_up_at and normalizes spent_amount", () => {
    const result = createTrackedDeal({
      title: "Samsung SSD",
      status: "used",
      spent_amount: "$159.99",
      expected_amount: "40",
    }, NOW);
    expect(result.ok && result.value).toMatchObject({
      status: "used",
      signed_up_at: "2026-12-09",
      follow_up_at: "2026-12-09",
      spent_amount: 159.99,
      expected_amount: 40,
    });
  });

  it("mergeTrackedDeals prefers the incoming copy on equal timestamps", () => {
    const merged = mergeTrackedDeals([deal({ title: "old" })], [deal({ title: "new" })]);
    expect(merged.map((item) => item.title)).toEqual(["new"]);
  });

  it("readTrackedDeals returns [] for non-array data", async () => {
    await expect(readTrackedDeals(makeEnv(TOKEN, { items: [] }).env)).resolves.toEqual([]);
  });
});
