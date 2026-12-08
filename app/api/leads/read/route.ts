import { z } from "zod";
import * as actions from "@/app/dashboard/leads/actions";
import { getAccessibleStores, getCurrentUser } from "@/lib/access";
import { MEMBERSHIP_LENGTH } from "@/lib/leads-delta";

export const dynamic = "force-dynamic";

const uuid = z.string().uuid();
const scope = z.array(uuid).max(100);
const lead = z.tuple([uuid]);
const READ_BODY_LIMIT = 16_384;
const DELTA_BODY_LIMIT = READ_BODY_LIMIT + MEMBERSHIP_LENGTH + 32;
const schemas = {
  loadLeadStoreDistribution: z.tuple([scope]),
  loadLeadCustomerHistory: lead,
  loadLeadDetail: lead,
  loadNextLeadCart: lead,
  loadLeadDeliveryCoverage: lead,
  loadLeadVoicePanel: lead,
  // Dos argumentos desde el tablero K (15-10-2026). Una pestaña vieja que manda
  // tres recibe un error y se queda con lo que ya tenía, en vez de pintar con
  // el código viejo una respuesta de forma nueva.
  loadLeadsInsightsPanel: z.tuple([scope, z.string().min(1).max(100)]),
  pollLeadsQueue: z.tuple([scope]),
  // La recarga parcial de «Por llamar» (28-11-2026): la base y sus huellas, nada más.
  loadLeadsQueueDelta: z.tuple([scope, z.object({
    since: z.string().datetime({ offset: true }),
    membership: z.string().length(MEMBERSHIP_LENGTH).regex(/^[0-9a-f]+$/).optional(),
    hashes: z.object({
      adNames: z.string().max(40),
      waNumbers: z.string().max(40),
      adDeclarations: z.string().max(40),
      agentNames: z.string().max(40),
      priorCoverage: z.string().max(40),
      shopifyLocations: z.string().max(40),
      coverageRules: z.string().max(40),
      listaNegra: z.string().max(40),
    }).strict(),
    catalogs: z.record(uuid, z.string().max(40)).refine((value) => Object.keys(value).length <= 100),
  }).strict()]),
  searchLeads: z.tuple([scope, z.string().max(200)]),
  loadLeadsForAudience: z.tuple([scope, z.enum(["por_llamar", "handoff", "yape", "seguimientos", "devolvieron", "ganados", "perdidos"])]),
  listLeadTemplates: lead,
  listQuickReplies: lead,
  loadLeadConversation: z.tuple([uuid, z.string().max(200).nullish(), z.boolean().optional(), z.boolean().optional()]),
  loadOrderDraft: lead,
  pollLeadState: lead,
  searchStoreProducts: z.tuple([uuid, z.string().max(200)]),
  listStoreVendedoras: lead,
  listYapeAlerts: z.tuple([]),
  listCallbackReturns: z.tuple([]),
  // Los dos avisos flotantes en una sola vuelta (02-12-2026). Las dos de arriba
  // siguen para las pestañas abiertas con el código anterior.
  listAdvisorAlerts: z.tuple([]),
} as const;

const envelope = z.object({
  operation: z.enum(Object.keys(schemas) as [keyof typeof schemas, ...(keyof typeof schemas)[]]),
  args: z.array(z.unknown()),
}).strict();

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

/**
 * Independent HTTP transport for UI reads. Existing functions still enforce
 * lead/store access through RLS before privileged enrichment.
 * POST is intentional: history/status reconciliation and the Yape heartbeat
 * can perform maintenance writes. They must not be cached or prefetched.
 * Never dispatch arbitrary action names (especially send/claim/register).
 */
export async function POST(request: Request) {
  const requestStartedAt = performance.now();
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return json({ error: "Origen inválido." }, 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Formato inválido." }, 415);
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > DELTA_BODY_LIMIT) return json({ error: "Solicitud demasiado grande." }, 413);
  const authStartedAt = performance.now();
  if (!await getCurrentUser()) return json({ error: "Sin sesión." }, 401);
  const authMs = Math.round(performance.now() - authStartedAt);

  const raw = await request.text();
  if (raw.length > DELTA_BODY_LIMIT) return json({ error: "Solicitud demasiado grande." }, 413);
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return json({ error: "Solicitud inválida." }, 400); }
  const parsed = envelope.safeParse(input);
  if (!parsed.success) return json({ error: "Solicitud inválida." }, 400);
  const { operation } = parsed.data;
  if (operation !== "loadLeadsQueueDelta" && Math.max(contentLength, raw.length) > READ_BODY_LIMIT) {
    return json({ error: "Solicitud demasiado grande." }, 413);
  }
  const params = schemas[operation].safeParse(parsed.data.args);
  if (!params.success) return json({ error: "Parámetros inválidos." }, 400);
  // This enrichment uses an admin client internally. Check the requested
  // store before handing it to the existing role check.
  if (operation === "listStoreVendedoras") {
    const stores = await getAccessibleStores();
    if (!stores.some((store) => store.id === params.data[0])) {
      return json({ error: "Sin acceso a esta tienda." }, 403);
    }
  }

  const startedAt = performance.now();
  try {
    // Explicit allowlist above plus validated tuples. A local server-side call
    // does not enter the browser's serialized Server Action queue.
    const handler = actions[operation] as (...args: never[]) => Promise<unknown>;
    const args = params.data.map((value) => value === null ? undefined : value);
    return json(await handler(...args as never[]));
  } catch {
    return json({ error: "No se pudo cargar la información." }, 500);
  } finally {
    // No phone numbers, lead ids, search text or customer content in telemetry.
    console.info(JSON.stringify({
      event: "leads.read", operation,
      durationMs: Math.round(performance.now() - startedAt),
      authMs, totalMs: Math.round(performance.now() - requestStartedAt),
    }));
  }
}

