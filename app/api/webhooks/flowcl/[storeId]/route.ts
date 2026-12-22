import { createHash, timingSafeEqual } from "node:crypto";
import { after, NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/db";
import { env } from "@/lib/env";
import { getStoreCreds } from "@/lib/ingest";
import { FlowClient } from "@/lib/flow/client";
import { confirmFlowPayment } from "@/lib/flow/confirm";
import { sendKeyForFlowPayment } from "@/lib/flow/key";

// Receptor de las confirmaciones de pago de Flow.cl.
//
// NO CONFUNDIR CON `app/api/webhooks/flow/`, que es Shopify Flow —carritos
// abandonados—. Son dos integraciones distintas que se llaman igual; ésta es
// la pasarela que cobra. La colisión de nombres ya vive en la base de datos
// (`stores.flow_webhook_secret_enc` es de la otra), así que aquí todo lleva
// `flowcl`.
//
// Se le pasa a Flow como `urlConfirmation` al crear cada cobro:
//   {SITE}/api/webhooks/flowcl/<storeId>?secret=<flowcl_webhook_secret de la tienda>
//
// No se configura en ningún panel de Flow: viaja en cada petición, y por eso
// el secreto puede ser POR TIENDA (0161) como los de Kapso y Aliclik.
//
// EL AVISO NO SE CREE. Flow manda un POST con un solo parámetro, `token`, sin
// firma y sin monto. Eso no dice que algo esté pagado: dice «mira otra vez».
// Lo que se escribe sale de consultar `payment/getStatus`, que va firmado con
// el secretKey. Por eso un aviso falsificado, como mucho, nos hace releer la
// verdad — el secreto de la URL es una puerta, no la cerradura.
//
// TODO RECHAZO SE ANOTA (22-12-2026). De 67 links ninguno se confirmó por acá y
// el log estaba vacío: los rechazos contestaban sin decir nada, así que no se
// podía saber si Flow no llegaba o si le cerrábamos la puerta. Y aunque el
// aviso falle, el repaso (`/api/cron/flow-reconcile`) encuentra
// el pago.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** La respuesta sale en segundos; el resto es la clave, que va después. */
export const maxDuration = 60;

/** Flow espera 15 s nuestra respuesta: su consulta tiene que caber de sobra. */
const STATUS_TIMEOUT_MS = 9_000;

const readSecret = (req: NextRequest): string | null =>
  req.nextUrl.searchParams.get("secret") ?? req.headers.get("x-webhook-secret");

/** Comparación en tiempo constante; longitudes distintas nunca son iguales. */
function secretEquals(provided: string | null, expected: string | null): boolean {
  if (!provided || !expected) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Por qué no se procesó un aviso. Nunca el secreto ni el token. */
function logRejected(req: NextRequest, storeId: string, motivo: string): void {
  console.warn(
    "[flowcl-webhook] rechazado",
    JSON.stringify({
      storeId: storeId.slice(0, 64),
      motivo,
      metodo: req.method,
      tipo: (req.headers.get("content-type") ?? "").slice(0, 80) || null,
      agente: (req.headers.get("user-agent") ?? "").slice(0, 80) || null,
    }),
  );
}

/**
 * El `token` del aviso. Flow documenta `application/x-www-form-urlencoded`,
 * pero `formData()` lanza si la cabecera falta o viene distinta, y un aviso
 * bueno se contestaba como «falta token». Se lee el cuerpo tal cual.
 */
async function readToken(req: NextRequest): Promise<string> {
  const fromUrl = () => (req.nextUrl.searchParams.get("token") ?? "").trim();
  try {
    if ((req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
      return String((await req.formData()).get("token") ?? "").trim() || fromUrl();
    }
    const raw = (await req.text()).trim();
    if (raw.startsWith("{")) {
      const token = (JSON.parse(raw) as { token?: unknown }).token;
      return (typeof token === "string" ? token.trim() : "") || fromUrl();
    }
    return (new URLSearchParams(raw).get("token") ?? "").trim() || fromUrl();
  } catch {
    return fromUrl();
  }
}

// GET: ping para validar la URL desde el navegador sin mandar un aviso real.
export async function GET(req: NextRequest, ctx: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await ctx.params;
  // Un GET con el secreto es la URL del aviso, no un ping: una redirección en
  // el camino convierte el POST de Flow en GET y le quita el token.
  if (req.nextUrl.searchParams.has("secret")) logRejected(req, storeId, "llego_como_get");
  return NextResponse.json({ ok: true, endpoint: "flowcl", storeId });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await ctx.params;

  // LAS CREDENCIALES SON DE ESTA TIENDA, no del entorno: la cuenta de Flow
  // decide en qué banco cae el dinero, así que no se comparte entre tiendas de
  // distinto titular. Y no hay respaldo a una cuenta global — una tienda mal
  // configurada tiene que fallar, no cobrar en la cuenta de otro.
  // Sin renovar el token de una app propia de Shopify (0271): aquí no se usa,
  // y el secreto todavía no se comprobó.
  const creds = await getStoreCreds(storeId, undefined, { renewOwnApp: false });
  if (!creds) {
    logRejected(req, storeId, "tienda_desconocida");
    return new NextResponse("unauthorized", { status: 401 });
  }
  const secret = readSecret(req);
  if (!secretEquals(secret, creds.flowcl_webhook_secret)) {
    logRejected(
      req,
      storeId,
      !secret ? "sin_secreto" : creds.flowcl_webhook_secret ? "secreto_distinto" : "tienda_sin_secreto",
    );
    return new NextResponse("unauthorized", { status: 401 });
  }
  if (!creds.flowcl_api_key || !creds.flowcl_secret_key) {
    // Sin credenciales no se puede consultar el estado, y sin consultarlo no
    // se escribe nada. Un 500 hace que Flow reintente, que es lo correcto:
    // el aviso es bueno, lo que falta es configuración nuestra.
    logRejected(req, storeId, "tienda_sin_credenciales");
    return NextResponse.json({ ok: false, error: "Flow.cl sin configurar" }, { status: 500 });
  }

  const token = await readToken(req);
  if (!token) {
    logRejected(req, storeId, "sin_token");
    // Un aviso sin token no se puede procesar nunca: 400 para que Flow no
    // reintente indefinidamente algo que no va a mejorar.
    return NextResponse.json({ ok: false, error: "falta token" }, { status: 400 });
  }

  try {
    const admin = createAdminSupabase();
    const result = await confirmFlowPayment(token, {
      admin,
      client: new FlowClient({
        apiKey: creds.flowcl_api_key,
        secretKey: creds.flowcl_secret_key,
        baseUrl: env.flowclApiBase(),
        timeoutMs: STATUS_TIMEOUT_MS,
      }),
    });

    // Solo la FORMA, nunca el token ni datos del pagador: este log se lee en
    // Vercel y el token abre el link de pago.
    console.log(
      "[flowcl-webhook]",
      JSON.stringify({ storeId, outcome: result.outcome, linkId: result.linkId ?? null }),
    );

    // La validación ya recalculó el Master (`applyPaymentValidation`). La clave
    // de recojo sale DESPUÉS de contestar: WhatsApp puede tardar y Flow no
    // espera. Solo con `registrado`: el aviso repetido no la manda dos veces.
    const { outcome, orderId, storeId: payStore, paymentId } = result;
    if (outcome === "registrado" && orderId && payStore && paymentId) {
      after(async () => {
        const key = await sendKeyForFlowPayment(admin, { storeId: payStore, orderId, paymentId });
        console.log("[flowcl-webhook] clave", JSON.stringify({ storeId, linkId: result.linkId ?? null, enviada: key.sent }));
      });
    }

    switch (result.outcome) {
      case "registrado":
      case "duplicado":
      case "sin_pagar":
        return NextResponse.json({ ok: true, outcome: result.outcome });
      case "desconocido":
        // 200 a propósito: el aviso se entendió y no hay nada que hacer con
        // él. Un 4xx haría a Flow reintentar un token que nunca será nuestro.
        return NextResponse.json({ ok: true, outcome: result.outcome });
      case "sin_registrar":
        // El dinero entró y el comprobante no cupo. Queda anotado en el link
        // con su `register_error`; 200 porque reintentar no lo va a arreglar
        // —haría falta que alguien mire—, y 5xx solo llenaría de reintentos.
        console.error("[flowcl-webhook] pago sin registrar", result.message);
        return NextResponse.json({ ok: true, outcome: result.outcome });
    }
  } catch (e) {
    // 5xx: fallo transitorio (Flow caído, red, base de datos). Que reintente.
    const message = e instanceof Error ? e.message : "internal error";
    console.error("[flowcl-webhook] error", message);
    return NextResponse.json({ ok: false, error: "no se pudo procesar" }, { status: 500 });
  }
}
