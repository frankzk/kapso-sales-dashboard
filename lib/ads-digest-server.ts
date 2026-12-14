import "server-only";

// El resumen diario del gasto en Meta por correo (owner, 14-12-2026, MOM §17.8). Lo corre /api/cron/ads-digest cada
// mañana. Para cada organización con clave de Resend: el CPA por producto de cada tienda activa con el rango «3 días»
// del tablero (hoy y los 3 anteriores; la cuenta usa solo los días con el gasto completo), leído con las MISMAS
// funciones del tablero dentro de `asService`, y un correo a los DUEÑOS de la organización (`memberships.role =
// 'owner'`, su correo de la cuenta de Kapta: no se guarda en otro lado).
//
// Una vez por día: la clave de idempotencia de Resend es la organización y el día. La línea de log no lleva correos.

import { createAdminSupabase } from "@/lib/db";
import { asService } from "@/lib/service-context";
import { defaultRange } from "@/lib/access";
import { env } from "@/lib/env";
import { tzParts } from "@/lib/metrics";
import { loadStoreProductCpa } from "@/lib/producto-cpa-server";
import { resendKeyFor } from "@/lib/resend-marketing-server";
import { resendRequest } from "@/lib/resend-client";
import { adsDigestEmail, type AdsDigest, type DigestStore } from "@/lib/ads-digest";

/** El remitente: el dominio verificado de la cuenta de Resend. */
export const ADS_DIGEST_FROM = "Kapta <reportes@kenku.pe>";
/** «3 días»: hoy y los 3 anteriores (como el chip del tablero). */
export const ADS_DIGEST_DAYS = 4;

export interface AdsDigestOrgReport {
  orgId: string;
  stores: number;
  recipients: number;
  sent: boolean;
  skipped?: "sin_clave" | "sin_duenos" | "sin_tiendas";
  error?: string;
  counts?: AdsDigest["counts"];
  subject?: string;
  /** En modo prueba: el correo, para verlo. */
  preview?: { subject: string; html: string; text: string };
}

/** Los correos de los dueños de la organización. */
async function ownerEmails(orgId: string): Promise<string[]> {
  const admin = createAdminSupabase();
  const { data, error } = await admin.from("memberships").select("user_id").eq("org_id", orgId).eq("role", "owner");
  if (error) throw new Error(`los dueños (${error.message})`);
  const emails = await Promise.all(
    ((data ?? []) as { user_id: string }[]).map(async (m) => {
      const { data: u } = await admin.auth.admin.getUserById(m.user_id);
      return u?.user?.email?.trim().toLowerCase() || null;
    }),
  );
  return [...new Set(emails.filter((e): e is string => !!e))];
}

/** Corre el resumen. `dry`: lo arma y lo devuelve, sin mandarlo. Nunca lanza. */
export async function runAdsDigest(opts: { dry?: boolean; now?: Date; fetchImpl?: typeof fetch } = {}): Promise<{ ok: boolean; orgs: AdsDigestOrgReport[]; error?: string }> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const admin = createAdminSupabase();
  const { data: settings, error: setErr } = await admin.from("resend_settings").select("org_id");
  if (setErr) return { ok: false, orgs: [], error: "No se pudieron leer las organizaciones con Resend." };
  const orgs: AdsDigestOrgReport[] = [];
  for (const { org_id: orgId } of (settings ?? []) as { org_id: string }[]) {
    const report: AdsDigestOrgReport = { orgId, stores: 0, recipients: 0, sent: false };
    orgs.push(report);
    try {
      const key = await resendKeyFor(admin, orgId);
      if (!key) {
        report.skipped = "sin_clave";
        continue;
      }
      const to = await ownerEmails(orgId);
      report.recipients = to.length;
      if (!to.length) {
        report.skipped = "sin_duenos";
        continue;
      }
      const { data: storeRows, error: stErr } = await admin
        .from("stores")
        .select("id,name,currency,timezone")
        .eq("org_id", orgId)
        .eq("status", "active")
        .order("name");
      if (stErr) throw new Error(`las tiendas (${stErr.message})`);
      const stores = (storeRows ?? []) as { id: string; name: string; currency: string | null; timezone: string | null }[];
      report.stores = stores.length;
      if (!stores.length) {
        report.skipped = "sin_tiendas";
        continue;
      }
      const timezone = stores[0]!.timezone || "America/Lima";
      const range = defaultRange(ADS_DIGEST_DAYS, timezone, nowIso);
      const digestStores: DigestStore[] = await asService(() =>
        Promise.all(
          stores.map(async (s): Promise<DigestStore> => {
            try {
              const result = await loadStoreProductCpa({ id: s.id, currency: s.currency || "PEN", timezone: s.timezone || timezone }, range, nowIso);
              if (!result) return { storeId: s.id, name: s.name, data: null, error: "sin ventas ni gasto en esos días" };
              if (result.status === "error") return { storeId: s.id, name: s.name, data: null, error: result.message };
              return { storeId: s.id, name: s.name, data: result.data.stores.find((x) => x.storeId === s.id) ?? null, error: null };
            } catch (e) {
              return { storeId: s.id, name: s.name, data: null, error: e instanceof Error ? e.message : "error desconocido" };
            }
          }),
        ),
      );
      const email = adsDigestEmail({ stores: digestStores, siteUrl: env.siteUrl(), range });
      report.counts = email.counts;
      report.subject = email.subject;
      if (opts.dry) {
        report.preview = { subject: email.subject, html: email.html, text: email.text };
        continue;
      }
      const day = tzParts(nowIso, timezone).date;
      const sent = await resendRequest<{ id?: string }>(
        key,
        "/emails",
        { json: { from: ADS_DIGEST_FROM, to, subject: email.subject, html: email.html, text: email.text }, idempotencyKey: `ads-digest-${orgId}-${day}` },
        opts.fetchImpl,
      );
      if (!sent.ok) {
        report.error = `Resend no lo mandó (${sent.error.status ?? "red"} ${sent.error.name ?? ""})`.trim();
        continue;
      }
      report.sent = true;
    } catch (e) {
      report.error = `No se pudo armar: ${e instanceof Error ? e.message : "error desconocido"}`;
    }
  }
  return { ok: orgs.every((o) => !o.error), orgs };
}
