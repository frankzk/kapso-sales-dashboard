import { EMPTY_PACE_ROW, type PaceRow, type PacingStore } from "@/lib/meta-pacing";

/** La tabla `meta_ad_account_pacing` en memoria: escribe solo sobre la versión que se leyó. */
export function memoryPacing(): PacingStore & { rows: Map<string, PaceRow>; seed(accountId: string, patch: Partial<PaceRow>): void } {
  const rows = new Map<string, PaceRow>();
  const get = (id: string) => rows.get(id) ?? { ...EMPTY_PACE_ROW, recent: [] };
  return {
    rows,
    seed(accountId, patch) {
      rows.set(accountId, { ...get(accountId), ...patch });
    },
    async read(accountId) {
      return { ...get(accountId), recent: [...get(accountId).recent] };
    },
    async save(accountId, version, patch) {
      const row = get(accountId);
      if (row.version !== version) return false;
      rows.set(accountId, { ...row, ...patch, version: version + 1 });
      return true;
    },
  };
}
