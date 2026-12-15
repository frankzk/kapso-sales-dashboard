// El estado de «Publicar videos» (MOM §17.9) en Supabase: las tablas
// `meta_publish_jobs` y `meta_publish_items` (0382). Solo servidor, con la
// clave de servicio; quien llama ya comprobó que la persona administra la
// tienda.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PublishItem, PublishItemPatch, PublishJob, PublishJobPatch, PublishStore } from "./meta-publish-job";

const OPEN_ITEM = ["pending", "uploading", "processing"];

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function jobRow(row: Record<string, unknown>): PublishJob {
  return { ...(row as unknown as PublishJob), daily_spend_cap: num(row.daily_spend_cap), attempts: num(row.attempts) ?? 0 };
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

/** true: la base todavía no tiene las tablas de 0382. */
export function isPublishMigrationMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  return Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /meta_publish_(jobs|items)/.test(error.message ?? "")));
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
  };
}
