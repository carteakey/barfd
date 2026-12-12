import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PINNED_DEALS,
  PINS_KEY,
  createPinnedDeal,
  mergePinnedDeals,
  normalizePinnedDeal,
  readPinnedDeals,
  sortPinnedDeals,
  type PinnedDeal,
} from "../_shared/pins";
import type { Env } from "../_shared/topics";
import {
  onRequestDelete,
  onRequestGet,
  onRequestOptions,
  onRequestPost,
  onRequestPut,
} from "./pins";

const TOKEN = "pins-token";
const NOW = new Date("2026-12-12T12:00:00Z");
const URL_BASE = "https://barfd.example/api/pins";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function makeEnv(token: string | null = TOKEN, items?: unknown) {
  const store = new Map<string, string>();
  if (items !== undefined) store.set(PINS_KEY, typeof items === "string" ? items : JSON.stringify(items));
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

function request(
  method: string,
  { body, token = TOKEN, query = "" }: { body?: unknown; token?: string | null; query?: string } = {},
) {
  return new Request(`${URL_BASE}${query}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined || method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

function stored(store: Map<string, string>): PinnedDeal[] {
  return JSON.parse(store.get(PINS_KEY) ?? "[]");
}

function pin(overrides: Partial<PinnedDeal> = {}): PinnedDeal {
  return {
    topic_id: "101",
    title: "Samsung 990 Pro 2TB SSD $159",
    dealer: "Amazon",
    thread_url: "https://forums.redflagdeals.com/samsung-101/",
    offer_url: "https://amazon.ca/ssd",
    score: 42,
    pinned_at: "2026-12-10T00:00:00.000Z",
    updated_at: "2026-12-10T00:00:00.000Z",
    ...overrides,
  };
}

const HANDLERS = {
  GET: onRequestGet,
  POST: onRequestPost,
  PUT: onRequestPut,
  DELETE: onRequestDelete,
} as const;

describe("/api/pins auth", () => {
  it("answers OPTIONS with 204 and CORS headers", () => {
    const response = onRequestOptions();
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, DELETE, OPTIONS");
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
      const { env, store } = makeEnv(TOKEN, [pin()]);
      const before = store.get(PINS_KEY);
      const response = await HANDLERS[method as keyof typeof HANDLERS]({
        request: request(method, { body: { topic_id: "101", title: "x" }, token: token as string | null, query: "?topic_id=101" }),
        env,
      });
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized", syncAvailable: true });
      expect(store.get(PINS_KEY)).toBe(before);
    },
  );
});

describe("/api/pins CRUD", () => {
  it("GET returns an empty list when nothing is stored", async () => {
    const { env } = makeEnv();
    const response = await onRequestGet({ request: request("GET"), env });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ items: [], syncAvailable: true });
  });

  it("GET drops unreadable and duplicate stored data rather than failing", async () => {
    expect((await (await onRequestGet({ request: request("GET"), env: makeEnv(TOKEN, "{oops").env })).json()).items).toEqual([]);
    const mixed = makeEnv(TOKEN, [pin(), pin({ title: "dup" }), { topic_id: "bad" }, "junk"]);
    const body = await (await onRequestGet({ request: request("GET"), env: mixed.env })).json();
    expect(body.items).toEqual([pin()]);
  });

  it("POST creates a pin and updates an existing one in place without duplicating", async () => {
    const { env, store } = makeEnv();
    const first = await onRequestPost({
      request: request("POST", {
        body: {
          topic_id: 101,
          title: "  Samsung SSD  ",
          dealer: "Amazon",
          offer_url: "https://amazon.ca/ssd",
          score: 42.4,
          pinned_at: "1999-01-01T00:00:00Z",
          unknown_field: "ignored",
        },
      }),
      env,
    });
    expect(first.status).toBe(201);
    const { item } = await first.json();
    expect(item).toEqual({
      topic_id: "101",
      title: "Samsung SSD",
      dealer: "Amazon",
      offer_url: "https://amazon.ca/ssd",
      score: 42,
      pinned_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(stored(store)).toEqual([item]);

    // Re-posting the same topic_id updates snapshot and updated_at while preserving pinned_at.
    vi.setSystemTime(new Date("2026-12-13T08:00:00Z"));
    const second = await onRequestPost({
      request: request("POST", {
        body: { item: { topic_id: "101", title: "Samsung SSD updated", score: 50 } },
      }),
      env,
    });
    expect(second.status).toBe(200);
    const { item: updated } = await second.json();
    expect(updated).toEqual({
      topic_id: "101",
      title: "Samsung SSD updated",
      score: 50,
      pinned_at: NOW.toISOString(),
      updated_at: "2026-12-13T08:00:00.000Z",
    });
    expect(stored(store)).toEqual([updated]);
  });

  it.each([
    [{ title: "x" }, "topic_id must be a numeric RFD topic ID"],
    [{ topic_id: "abc", title: "x" }, "topic_id must be a numeric RFD topic ID"],
    [{ topic_id: 101 }, "title is required"],
    [{ topic_id: 101, title: "   " }, "title is required"],
    [{ topic_id: 101, title: "x".repeat(501) }, "title must be at most"],
    [{ topic_id: 101, title: "x", offer_url: "javascript:alert(1)" }, "offer_url must be an http(s) URL"],
    [{ topic_id: 101, title: "x", thread_url: "ftp://example.com" }, "thread_url must be an http(s) URL"],
    [{ topic_id: 101, title: "x", score: "high" }, "score must be a finite number"],
  ])("POST rejects %j", async (body, message) => {
    const { env, store } = makeEnv();
    const response = await onRequestPost({ request: request("POST", { body }), env });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(store.has(PINS_KEY)).toBe(false);
  });

  it("POST refuses past the item cap", async () => {
    const items = Array.from({ length: MAX_PINNED_DEALS }, (_, index) => pin({ topic_id: String(index + 1) }));
    const { env } = makeEnv(TOKEN, items);
    const response = await onRequestPost({ request: request("POST", { body: { topic_id: "9999", title: "x" } }), env });
    expect(response.status).toBe(400);
  });

  it("DELETE removes by topic_id", async () => {
    const { env, store } = makeEnv(TOKEN, [pin({ topic_id: "101" }), pin({ topic_id: "102" })]);
    const response = await onRequestDelete({ request: request("DELETE", { query: "?topic_id=101" }), env });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deleted: true });
    expect(stored(store).map((item) => item.topic_id)).toEqual(["102"]);

    expect((await onRequestDelete({ request: request("DELETE", { query: "?topic_id=101" }), env })).status).toBe(404);
    expect((await onRequestDelete({ request: request("DELETE"), env })).status).toBe(400);
  });

  it("PUT merges by topic_id, newer updated_at winning, and keeps server-only items", async () => {
    const serverOnly = pin({ topic_id: "200", title: "Pinned via MCP" });
    const serverNewer = pin({ topic_id: "201", title: "server newer", updated_at: "2026-12-12T00:00:00.000Z" });
    const serverOlder = pin({ topic_id: "202", title: "server older", updated_at: "2026-12-01T00:00:00.000Z" });
    const { env, store } = makeEnv(TOKEN, [serverOnly, serverNewer, serverOlder]);

    const response = await onRequestPut({
      request: request("PUT", {
        body: {
          items: [
            pin({ topic_id: "201", title: "browser stale", updated_at: "2026-12-05T00:00:00.000Z" }),
            pin({ topic_id: "202", title: "browser newer", updated_at: "2026-12-11T00:00:00.000Z" }),
            pin({ topic_id: "203", title: "Pinned in browser" }),
          ],
        },
      }),
      env,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.syncAvailable).toBe(true);
    const titles = Object.fromEntries(body.items.map((item: PinnedDeal) => [item.topic_id, item.title]));
    expect(titles).toEqual({
      "200": "Pinned via MCP",
      "201": "server newer",
      "202": "browser newer",
      "203": "Pinned in browser",
    });
    expect(stored(store)).toEqual(body.items);
  });

  it("PUT with replace: true makes the upload the whole list", async () => {
    const { env, store } = makeEnv(TOKEN, [pin({ topic_id: "101" })]);
    const response = await onRequestPut({
      request: request("PUT", { body: { items: [pin({ topic_id: "102" })], replace: true } }),
      env,
    });
    expect(response.status).toBe(200);
    expect(stored(store).map((item) => item.topic_id)).toEqual(["102"]);
  });

  it.each([
    [{}, "items must be an array"],
    [{ items: [pin(), pin()] }, "duplicate topic_id"],
    [{ items: [{ title: "missing id" }] }, "items[0]: topic_id"],
    [{ items: Array.from({ length: MAX_PINNED_DEALS + 1 }, (_, index) => pin({ topic_id: String(index + 1) })) }, "at most"],
  ])("PUT rejects %#", async (body, message) => {
    const { env, store } = makeEnv(TOKEN, [pin({ topic_id: "101" })]);
    const before = store.get(PINS_KEY);
    const response = await onRequestPut({ request: request("PUT", { body }), env });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(store.get(PINS_KEY)).toBe(before);
  });
});

describe("pins schema helpers", () => {
  it("createPinnedDeal accepts numeric topic_id and negative scores", () => {
    const result = createPinnedDeal({ topic_id: 555, title: "Meh deal", score: -4 }, NOW);
    expect(result.ok && result.value).toMatchObject({ topic_id: "555", score: -4 });
  });

  it("normalizePinnedDeal fills missing updated_at from pinned_at", () => {
    const { updated_at: _u, ...withoutUpdated } = pin();
    const result = normalizePinnedDeal(withoutUpdated, NOW);
    expect(result.ok && result.value.updated_at).toBe("2026-12-10T00:00:00.000Z");
  });

  it("sortPinnedDeals puts most recently pinned first", () => {
    const sorted = sortPinnedDeals([
      pin({ topic_id: "1", pinned_at: "2026-12-01T00:00:00.000Z" }),
      pin({ topic_id: "2", pinned_at: "2026-12-10T00:00:00.000Z" }),
    ]);
    expect(sorted.map((item) => item.topic_id)).toEqual(["2", "1"]);
  });

  it("mergePinnedDeals prefers incoming on equal timestamps", () => {
    const merged = mergePinnedDeals([pin({ title: "old" })], [pin({ title: "new" })]);
    expect(merged.map((item) => item.title)).toEqual(["new"]);
  });

  it("readPinnedDeals returns [] for non-array data", async () => {
    await expect(readPinnedDeals(makeEnv(TOKEN, { items: [] }).env)).resolves.toEqual([]);
  });
});
