import { isBearerAuthorized } from "../_shared/mcp/protocol";
import {
  MAX_PINNED_DEALS,
  createPinnedDeal,
  mergePinnedDeals,
  normalizePinnedDeals,
  readPinnedDeals,
  writePinnedDeals,
} from "../_shared/pins";
import { withSecurityHeaders } from "../_shared/responses";
import type { Env } from "../_shared/topics";

/**
 * Cross-device sync for pinned deals. Shares its KV key (`barfd:pins:v1`) and
 * bearer secret (`MCP_AUTH_TOKEN`) with the personal MCP tools.
 */

const MAX_BODY_BYTES = 512 * 1024;

export const PINS_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization",
  "access-control-max-age": "86400",
};

type Context = { request: Request; env: Env };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withSecurityHeaders({
      ...PINS_CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    }),
  });
}

/** Returns an error response when the caller may not use pins sync, otherwise null. */
async function authorize(request: Request, env: Env): Promise<Response | null> {
  if (!env.MCP_AUTH_TOKEN) return json({ error: "Server sync not configured", syncAvailable: false }, 501);
  if (!(await isBearerAuthorized(request, env.MCP_AUTH_TOKEN))) {
    return json({ error: "Unauthorized", syncAvailable: true }, 401);
  }
  return null;
}

async function readBody(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return { ok: false, response: json({ error: "Request body too large" }, 413) };
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return { ok: false, response: json({ error: "Request body must be a JSON object" }, 400) };
    }
    return { ok: true, body: body as Record<string, unknown> };
  } catch {
    return { ok: false, response: json({ error: "Invalid JSON body" }, 400) };
  }
}

export function onRequestOptions(): Response {
  return new Response(null, {
    status: 204,
    headers: withSecurityHeaders({ ...PINS_CORS_HEADERS, "cache-control": "no-store" }),
  });
}

export async function onRequestGet({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  return json({ items: await readPinnedDeals(env), syncAvailable: true });
}

/**
 * Uploads the browser's pin list. By default it merges by `topic_id`, keeping
 * whichever copy has the later `updated_at`. Send `{ items, replace: true }`
 * to make the upload the whole list, which propagates local unpins.
 */
export async function onRequestPut({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  const parsed = await readBody(request);
  if (!parsed.ok) return parsed.response;

  const incoming = normalizePinnedDeals(parsed.body.items);
  if (!incoming.ok) return json({ error: incoming.error }, 400);

  const items = parsed.body.replace === true
    ? incoming.value
    : mergePinnedDeals(await readPinnedDeals(env), incoming.value);
  if (items.length > MAX_PINNED_DEALS) {
    return json({ error: `at most ${MAX_PINNED_DEALS} pinned deals can be stored` }, 400);
  }
  await writePinnedDeals(env, items);
  return json({ items, syncAvailable: true });
}

export async function onRequestPost({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  const parsed = await readBody(request);
  if (!parsed.ok) return parsed.response;

  // Accept either the bare pin object or `{ item }`.
  const input = typeof parsed.body.item === "object" && parsed.body.item !== null ? parsed.body.item : parsed.body;
  const created = createPinnedDeal(input);
  if (!created.ok) return json({ error: created.error }, 400);

  const items = await readPinnedDeals(env);
  const existingIndex = items.findIndex((item) => item.topic_id === created.value.topic_id);
  if (existingIndex !== -1) {
    const updated = { ...created.value, pinned_at: items[existingIndex].pinned_at };
    const next = [...items];
    next[existingIndex] = updated;
    await writePinnedDeals(env, next);
    return json({ item: updated }, 200);
  }

  if (items.length >= MAX_PINNED_DEALS) {
    return json({ error: `at most ${MAX_PINNED_DEALS} pinned deals can be stored` }, 400);
  }
  await writePinnedDeals(env, [...items, created.value]);
  return json({ item: created.value }, 201);
}

export async function onRequestDelete({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;

  const topicId = new URL(request.url).searchParams.get("topic_id")?.trim();
  if (!topicId) return json({ error: "topic_id query parameter is required" }, 400);

  const items = await readPinnedDeals(env);
  const remaining = items.filter((item) => item.topic_id !== topicId);
  if (remaining.length === items.length) return json({ error: "Pinned deal not found" }, 404);
  await writePinnedDeals(env, remaining);
  return json({ deleted: true });
}
