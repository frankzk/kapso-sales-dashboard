import "server-only";

// La llamada a Claude Haiku 5.5 para las respuestas de Leads → Redes (MOM
// §25.4). Las reglas, el texto que se le da y el filtro viven en
// lib/social-ai.ts (puro). Nunca lanza: ante cualquier fallo devuelve null y
// quien llama cae a los textos fijos de lib/social-auto.ts.

import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { buildSystemPrompt, buildUserPrompt, parseAiReply, SOCIAL_AI_MODEL, SOCIAL_AI_SCHEMA, type CatalogItem, type SocialAiInput, type SocialAiReply, type SocialModeration } from "@/lib/social-ai";
import { buildModerationSystemPrompt, buildModerationUserPrompt, parseModerations, SOCIAL_MODERATION_SCHEMA } from "@/lib/social-moderation";
import { loadStoreOrderPlatform, wooSaleClient } from "@/lib/woocommerce-orders";
import { wooGetPage } from "@/lib/woocommerce";
import { withWooAuthFallback } from "@/lib/woocommerce-intake";

const ANTHROPIC_VERSION = "2023-06-01";
const TIMEOUT_MS = 25_000;
const CATALOG_TTL_MS = 10 * 60_000;
const CATALOG_MAX_PAGES = 5;
const catalogCache = new Map<string, { at: number; items: CatalogItem[] }>();

export function socialAiConfigured(): boolean {
  return Boolean(env.anthropicApiKey());
}

/** El modelo: Claude Haiku 5.5 (el más económico); se cambia con SOCIAL_AI_MODEL sin tocar código. */
function model(): string {
  return process.env.SOCIAL_AI_MODEL?.trim() || SOCIAL_AI_MODEL;
}

/**
 * El catálogo publicado de la tienda con su precio (WooCommerce, en vivo; 10
 * minutos en memoria). Todas las páginas (100 por página, hasta 500 productos):
 * con una sola página de 60 la IA no encontraba productos que sí se venden
 * (28-11-2026). Si WooCommerce no responde, se sigue con lo último que se leyó.
 */
export async function storeCatalog(admin: SupabaseClient, storeId: string): Promise<CatalogItem[]> {
  const hit = catalogCache.get(storeId);
  if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.items;
  try {
    const platform = await loadStoreOrderPlatform(admin, storeId);
    if (!platform.ok || platform.platform !== "woocommerce") return hit?.items ?? [];
    const client = wooSaleClient(platform.creds, { timeoutMs: 10_000 });
    const items: CatalogItem[] = [];
    for (let page = 1; page <= CATALOG_MAX_PAGES; page++) {
      const result = await withWooAuthFallback(client, (opts) =>
        wooGetPage<{ name: string; price: string; status: string }>(opts, "/products", { status: "publish", per_page: 100, page, _fields: "name,price,status" }));
      for (const p of result.value.items) {
        if (p.status !== "publish" || !p.name) continue;
        const price = Number(p.price);
        items.push({ name: p.name.trim(), price: Number.isFinite(price) && price > 0 ? price : null });
      }
      const pages = result.value.totalPages;
      if (result.value.items.length < 100 || (pages != null && page >= pages)) break;
    }
    console.info(`[social-ai] catálogo tienda ${storeId}: ${items.length} productos`);
    catalogCache.set(storeId, { at: Date.now(), items });
    return items;
  } catch (e) {
    console.warn(`[social-ai] catálogo no disponible (tienda ${storeId}): ${e instanceof Error ? e.message : String(e)}`);
    // Un fallo no borra lo que ya se sabía; se vuelve a intentar en un minuto.
    const keep = hit?.items ?? [];
    catalogCache.set(storeId, { at: Date.now() - CATALOG_TTL_MS + 60_000, items: keep });
    return keep;
  }
}

function extractText(json: unknown): string {
  const content = (json as { content?: Array<{ type?: string; text?: string }> })?.content ?? [];
  return content.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("");
}

/** Pide la respuesta al modelo. Null si no hay clave, falla, se niega o no devuelve el formato. */
export async function generateSocialAiReply(input: SocialAiInput, fetchImpl: typeof fetch = fetch): Promise<SocialAiReply | null> {
  const apiKey = env.anthropicApiKey();
  if (!apiKey) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const send = (structured: boolean) =>
    fetchImpl(`${env.anthropicApiBase()}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      body: JSON.stringify({
        model: model(),
        max_tokens: 2048,
        output_config: { effort: "low", ...(structured ? { format: { type: "json_schema", schema: SOCIAL_AI_SCHEMA } } : {}) },
        system: buildSystemPrompt(input.storeName),
        messages: [{
          role: "user",
          content: `${buildUserPrompt(input)}${structured ? "" : '\n\nDevuelve solo un JSON: {"omitir": boolean, "moderacion": "ok" | "queja" | "insulto" | "spam", "publico": string, "privado": string}.'}`,
        }],
      }),
      signal: controller.signal,
    });
  try {
    let res = await send(true);
    // Un modelo configurado sin salida estructurada: se repite pidiendo el JSON en el texto.
    if (res.status === 400) {
      const body = await res.clone().text().catch(() => "");
      if (/format|json_schema|output_config/i.test(body)) res = await send(false);
    }
    if (!res.ok) return null;
    const json = await res.json();
    if ((json as { stop_reason?: string }).stop_reason === "refusal") return null;
    return parseAiReply(extractText(json), input.kind, input.whatsapp);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Cuántos comentarios se clasifican por llamada. */
export const MODERATION_BATCH = 20;

/**
 * Clasifica comentarios sin responderlos (owner, 07-12-2026): las respuestas
 * dentro de un hilo y «Revisar comentarios anteriores». Hasta MODERATION_BATCH
 * por llamada. Los que el modelo no devolvió quedan fuera del mapa (sin revisar).
 */
export async function classifySocialComments(storeName: string, items: Array<{ id: string; text: string }>, postText: string | null = null, fetchImpl: typeof fetch = fetch): Promise<Map<string, SocialModeration>> {
  const apiKey = env.anthropicApiKey();
  const batch = items.filter((i) => i.text.trim()).slice(0, MODERATION_BATCH);
  if (!apiKey || !batch.length) return new Map();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${env.anthropicApiBase()}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      body: JSON.stringify({
        model: model(),
        max_tokens: 2048,
        output_config: { effort: "low", format: { type: "json_schema", schema: SOCIAL_MODERATION_SCHEMA } },
        system: buildModerationSystemPrompt(storeName),
        messages: [{ role: "user", content: buildModerationUserPrompt(batch, postText) }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return new Map();
    const json = await res.json();
    if ((json as { stop_reason?: string }).stop_reason === "refusal") return new Map();
    return parseModerations(extractText(json), batch.map((i) => i.id));
  } catch {
    return new Map();
  } finally {
    clearTimeout(timer);
  }
}
