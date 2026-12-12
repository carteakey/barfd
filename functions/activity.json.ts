import { ACTIVITY_KEY, parseActivity, toPublicActivity } from "./_shared/activity";
import { conditionalJsonResponse } from "./_shared/responses";
import type { Env } from "./_shared/topics";

/**
 * Serves per-topic recent reply velocity computed by the scheduled refresh
 * Worker. Public, ETag-cached like `/topics.json` and `/enrichment.json`.
 */
export async function onRequestGet({ env, request }: { env: Env; request?: Request }) {
  const doc = toPublicActivity(parseActivity(await env.TOPICS_KV.get(ACTIVITY_KEY)));
  return conditionalJsonResponse(JSON.stringify(doc), request);
}
