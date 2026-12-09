import { isBearerAuthorized } from "../_shared/mcp/protocol";
import { withSecurityHeaders } from "../_shared/responses";
import type { Env } from "../_shared/topics";
import {
  MAX_TRACKED_DEALS,
  createTrackedDeal,
  mergeTrackedDeals,
  normalizeTrackedDeals,
  readTrackedDeals,
  updateTrackedDeal,
  writeTrackedDeals,
} from "../_shared/tracker";

/**
 * Cross-device sync for the deal follow-up tracker. Shares its KV key and its
 * bearer secret (`MCP_AUTH_TOKEN`) with the personal MCP tools.
 */

const MAX_BODY_BYTES = 512 * 1024;

export const TRACKER_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization",
  "access-control-max-age": "86400",
};

type Context = { request: Request; env: Env };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withSecurityHeaders({
      ...TRACKER_CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    }),
  });
}

/** Returns an error response when the caller may not use the tracker, otherwise null. */
async function authorize(request: Request, env: Env): Promise<Response | null> {
  if (!env.MCP_AUTH_TOKEN) return json({ error: "Server sync not configured", syncAvailable: false }, 501);
  if (!(await isBearerAuthorized(request, env.MCP_AUTH_TOKEN))) {
    return json({ error: "Unauthorized", syncAvailable: true }, 401);
  }
  return null;
}

async function readBody(request: Request): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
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
    headers: withSecurityHeaders({ ...TRACKER_CORS_HEADERS, "cache-control": "no-store" }),
  });
}

export async function onRequestGet({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  return json({ items: await readTrackedDeals(env), syncAvailable: true });
}

/**
 * Uploads the browser's full list. By default it is merged by `id`, keeping
 * whichever copy has the later `updated_at`, so items created through MCP
 * survive a sync from a browser that has not seen them yet. Send
 * `{ items, replace: true }` to make the upload the whole list, which is how a
 * browser propagates its own deletions.
 */
export async function onRequestPut({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  const parsed = await readBody(request);
  if (!parsed.ok) return parsed.response;

  const incoming = normalizeTrackedDeals(parsed.body.items);
  if (!incoming.ok) return json({ error: incoming.error }, 400);

  const items = parsed.body.replace === true
    ? incoming.value
    : mergeTrackedDeals(await readTrackedDeals(env), incoming.value);
  if (items.length > MAX_TRACKED_DEALS) {
    return json({ error: `at most ${MAX_TRACKED_DEALS} tracked deals can be stored` }, 400);
  }
  await writeTrackedDeals(env, items);
  return json({ items, syncAvailable: true });
}

export async function onRequestPost({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  const parsed = await readBody(request);
  if (!parsed.ok) return parsed.response;

  // Accept either the bare item or `{ item }`.
  const input = typeof parsed.body.item === "object" && parsed.body.item !== null ? parsed.body.item : parsed.body;
  const created = createTrackedDeal(input);
  if (!created.ok) return json({ error: created.error }, 400);

  const items = await readTrackedDeals(env);
  if (items.length >= MAX_TRACKED_DEALS) {
    return json({ error: `at most ${MAX_TRACKED_DEALS} tracked deals can be stored` }, 400);
  }
  await writeTrackedDeals(env, [...items, created.value]);
  return json({ item: created.value }, 201);
}

export async function onRequestPatch({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;
  const parsed = await readBody(request);
  if (!parsed.ok) return parsed.response;

  const { id, ...patch } = parsed.body;
  if (typeof id !== "string" || !id) return json({ error: "id is required" }, 400);

  const items = await readTrackedDeals(env);
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) return json({ error: "Tracked deal not found" }, 404);

  const updated = updateTrackedDeal(items[index], patch);
  if (!updated.ok) return json({ error: updated.error }, 400);
  const next = [...items];
  next[index] = updated.value;
  await writeTrackedDeals(env, next);
  return json({ item: updated.value });
}

export async function onRequestDelete({ request, env }: Context): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return json({ error: "id query parameter is required" }, 400);

  const items = await readTrackedDeals(env);
  const remaining = items.filter((item) => item.id !== id);
  if (remaining.length === items.length) return json({ error: "Tracked deal not found" }, 404);
  await writeTrackedDeals(env, remaining);
  return json({ deleted: true });
}
