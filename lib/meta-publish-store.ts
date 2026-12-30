// El estado de «Publicar videos» (MOM §17.9) en Supabase: las tablas
// `meta_publish_jobs` y `meta_publish_items` (0382, 0394) y el ritmo de cada
// cuenta, `meta_ad_account_pacing` (0394). Solo servidor, con la clave de
// servicio; quien llama ya comprobó que la persona administra la tienda.

import type { SupabaseClient } from "@supabase/supabase-js";
import { publishJobView, type PublishItem, type PublishItemPatch, type PublishJob, type PublishJobPatch, type PublishJobView, type PublishStore } from "./meta-publish-job";
import { EMPTY_PACE_ROW, type PacePatch, type PaceRow, type PacingStore } from "./meta-pacing";

const OPEN_ITEM = ["pending", "uploading", "processing"];

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function jobRow(row: Record<string, unknown>): PublishJob {
  return { ...(row as unknown as PublishJob), daily_spend_cap: num(row.daily_spend_cap), daily_budget: num(row.daily_budget), part: num(row.part) ?? 1, parts: num(row.parts) ?? 1, attempts: num(row.attempts) ?? 0 };
}

function itemRow(row: Record<string, unknown>): PublishItem {
  return {
    ...(row as unknown as PublishItem),
    position: num(row.position) ?? 0,
    file_size: num(row.file_size) ?? 0,
    next_start: num(row.next_start),
    next_end: num(row.next_end),
    attempts: num(row.attempts) ?? 0,
    upload_starts: num(row.upload_starts) ?? 0,
  };
}

/** true: a la base le faltan las tablas de 0382 o las columnas de 0394. */
export function isPublishMigrationMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error || error.code === "23505") return false;
  return ["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code ?? "") || /meta_publish_(jobs|items)/.test(error.message ?? "");
}

export function supabasePublishStore(admin: SupabaseClient): PublishStore {
  const check = (error: { message: string } | null) => {
    if (error) throw new Error(`No se pudo guardar el avance de la tanda: ${error.message}`);
  };
  return {
    async getJob(jobId) {
      const { data, error } = await admin.from("meta_publish_jobs").select("*").eq("id", jobId).maybeSingle();
      check(error);
      return data ? jobRow(data) : null;
    },
    async claimJob(jobId, nowIso, untilIso) {
      const { data, error } = await admin
        .from("meta_publish_jobs")
        .update({ locked_until: untilIso })
        .eq("id", jobId)
        .in("status", ["pending", "running"])
        .or(`locked_until.is.null,locked_until.lt.${nowIso}`)
        .select("id");
      check(error);
      return Boolean(data?.length);
    },
    async updateJob(jobId, patch: PublishJobPatch) {
      const { error } = await admin.from("meta_publish_jobs").update(patch).eq("id", jobId);
      check(error);
    },
    async listItems(jobId) {
      const { data, error } = await admin.from("meta_publish_items").select("*").eq("job_id", jobId).order("position");
      check(error);
      return (data ?? []).map(itemRow);
    },
    async claimItem(itemId, nowIso, untilIso) {
      // Una sola sentencia: si dos pasos van por el mismo video, gana uno.
      const { data, error } = await admin
        .from("meta_publish_items")
        .update({ locked_until: untilIso })
        .eq("id", itemId)
        .in("status", OPEN_ITEM)
        .or(`locked_until.is.null,locked_until.lt.${nowIso}`)
        .select("*");
      check(error);
      return data?.[0] ? itemRow(data[0]) : null;
    },
    async updateItem(itemId, patch: PublishItemPatch) {
      const { error } = await admin.from("meta_publish_items").update(patch).eq("id", itemId);
      check(error);
    },
    async itemCancelled(itemId) {
      const { data, error } = await admin.from("meta_publish_items").select("status").eq("id", itemId).maybeSingle();
      check(error);
      return data?.status === "cancelled";
    },
  };
}

/** Reabrir una tanda falla si ya hay otra abierta con los mismos archivos (`meta_publish_jobs_live_key`). PURA. */
export function retryErrorText(e: unknown): string {
  const message = e instanceof Error ? e.message : "";
  return /meta_publish_jobs_live_key/.test(message)
    ? "Ya hay otra tanda en marcha con estos mismos archivos en esta campaña. Espera a que termine."
    : message || "No se pudo reintentar la tanda.";
}

export interface PublishGroupEntry {
  job: PublishJob;
  items: PublishItem[];
  view: PublishJobView;
}

/** Las tandas de un lote (o una sola, con `jobId`) y sus archivos, solo de las tiendas dadas. */
export async function listPublishGroup(admin: SupabaseClient, groupId: string, storeIds: readonly string[], jobId?: string): Promise<PublishGroupEntry[]> {
  const jobs = await admin
    .from("meta_publish_jobs")
    .select("*")
    .eq(jobId ? "id" : "batch_group_id", jobId ?? groupId)
    .in("store_id", [...storeIds])
    .order("part");
  if (jobs.error) throw jobs.error;
  const rows = (jobs.data ?? []).map(jobRow);
  if (!rows.length) return [];
  const items = await admin
    .from("meta_publish_items")
    .select("*")
    .in("job_id", rows.map((j) => j.id))
    .order("position")
    .limit(1000);
  if (items.error) throw items.error;
  const all = (items.data ?? []).map(itemRow);
  return rows.map((job) => {
    const own = all.filter((i) => i.job_id === job.id);
    return { job, items: own, view: publishJobView(job, own) };
  });
}

/**
 * Cancela lo que todavía no es anuncio (y, con `includeFailed`, lo fallido) de
 * esas tandas. Lo creado en Meta no se toca. Devuelve los archivos cancelados
 * AHORA: llamarla otra vez no cambia nada y devuelve cero.
 *
 * Primero los archivos y después la tanda: así un paso que esté trabajando no la
 * da por terminada con archivos sueltos. Que nada reviva lo cuida la base (0397).
 */
export async function cancelPublishItems(admin: SupabaseClient, entries: readonly PublishGroupEntry[], includeFailed: boolean): Promise<{ jobId: string; itemId: string }[]> {
  const items = await admin
    .from("meta_publish_items")
    .update({ status: "cancelled", next_check_at: null })
    .in("job_id", entries.map((e) => e.job.id))
    .in("status", includeFailed ? [...OPEN_ITEM, "failed"] : OPEN_ITEM)
    .select("id, job_id");
  if (items.error) throw items.error;
  const rows = ((items.data ?? []) as { id: string; job_id: string }[]).map((r) => ({ jobId: r.job_id, itemId: r.id }));
  // Una tanda que ya había terminado sigue «terminada»: solo se descartó lo que
  // falló. Una en marcha con archivos cancelados y ninguno de ahora es una
  // cancelación que se cortó a medias: se cierra aquí.
  const left = (e: PublishGroupEntry) => (e.job.status === "pending" || e.job.status === "running") && e.items.some((i) => i.status === "cancelled");
  const jobIds = entries.filter((e) => e.job.status !== "done" && (rows.some((r) => r.jobId === e.job.id) || left(e))).map((e) => e.job.id);
  if (jobIds.length) {
    const jobs = await admin.from("meta_publish_jobs").update({ status: "cancelled", error: null, next_retry_at: null, wait_kind: null, wait_reason: null }).in("id", jobIds);
    if (jobs.error) throw jobs.error;
  }
  return rows;
}

// ── El ritmo de cada cuenta (0394) ─────────────────────────────────────────

const ms = (v: unknown): number | null => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};
const at = (v: number | null | undefined): string | null => (v == null ? null : new Date(v).toISOString());

/** Las columnas de `meta_ad_account_pacing` que cambia un parche. PURA. */
export function pacingColumns(patch: PacePatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.recent) out.recent_creations = patch.recent.map((t) => new Date(t).toISOString());
  if ("lockHolder" in patch) out.lock_holder = patch.lockHolder;
  if ("lockUntil" in patch) out.lock_until = at(patch.lockUntil);
  if ("pausedUntil" in patch) out.paused_until = at(patch.pausedUntil);
  if ("pauseKind" in patch) out.pause_kind = patch.pauseKind;
  if ("pauseReason" in patch) out.pause_reason = patch.pauseReason;
  if (patch.strikes != null) out.strikes = patch.strikes;
  if ("usagePct" in patch) {
    out.usage_pct = patch.usagePct;
    out.usage_at = new Date().toISOString();
  }
  return out;
}

function pacingRow(row: Record<string, unknown>): PaceRow {
  return {
    recent: ((row.recent_creations as unknown[] | null) ?? []).map(ms).filter((t): t is number => t != null),
    lockHolder: (row.lock_holder as string | null) ?? null,
    lockUntil: ms(row.lock_until),
    pausedUntil: ms(row.paused_until),
    pauseKind: (row.pause_kind as PaceRow["pauseKind"]) ?? null,
    pauseReason: (row.pause_reason as string | null) ?? null,
    strikes: num(row.strikes) ?? 0,
    usagePct: num(row.usage_pct),
    version: num(row.version) ?? 0,
  };
}

export function supabasePacingStore(admin: SupabaseClient): PacingStore {
  const table = "meta_ad_account_pacing";
  const check = (error: { message: string } | null) => {
    if (error) throw new Error(`No se pudo leer el ritmo de la cuenta de Meta: ${error.message}`);
  };
  return {
    async read(accountId) {
      const found = await admin.from(table).select("*").eq("account_id", accountId).maybeSingle();
      check(found.error);
      if (found.data) return pacingRow(found.data);
      // La primera vez de la cuenta. Si otro la creó a la vez, gana la suya.
      const created = await admin.from(table).upsert({ account_id: accountId }, { onConflict: "account_id", ignoreDuplicates: true });
      check(created.error);
      const again = await admin.from(table).select("*").eq("account_id", accountId).maybeSingle();
      check(again.error);
      return again.data ? pacingRow(again.data) : EMPTY_PACE_ROW;
    },
    async save(accountId, version, patch) {
      const { data, error } = await admin
        .from(table)
        .update({ ...pacingColumns(patch), version: version + 1 })
        .eq("account_id", accountId)
        .eq("version", version)
        .select("account_id");
      check(error);
      return Boolean(data?.length);
    },
  };
}
