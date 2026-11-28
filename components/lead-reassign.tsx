"use client";

// «Reasignar cita» (owner, 28-11-2026; 0358, MOM «Bloques por asesora»). Sale en
// el aviso «No se pudo tomar el lead» solo a quien tiene `leads.reassign`: pasa la
// cita a otra asesora de la tienda o la suelta para el reparto normal. El servidor
// vuelve a comprobar el permiso, la tienda y que la cita siga vigente.

import { useEffect, useState } from "react";
import { Badge, Banner, FIELD, OpsButton } from "@/components/ops-ui";
import {
  loadLeadAppointmentNotice,
  loadReassignOptions,
  reassignLeadAppointment,
  type LeadAppointmentNotice as Notice,
  type ReassignOptions,
} from "@/app/dashboard/leads/reassign-actions";

/** Valor del radio «Soltarla»: no es un id de usuario. */
const RELEASE = "__soltar__";

export function LeadReassignButton({
  leadId,
  holderName,
  onDone,
}: {
  leadId: string;
  holderName: string | null;
  /** Se llama con el mensaje de éxito; quien lo usa cierra el aviso. */
  onDone: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [options, setOptions] = useState<ReassignOptions | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setOpen(true);
    setError(null);
    setLoading(true);
    try {
      const o = await loadReassignOptions(leadId);
      setOptions(o);
      if (!o.ok) setError(o.error);
    } catch {
      setError("No se pudo cargar a quién pasarla. Intenta nuevamente.");
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (!choice || saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await reassignLeadAppointment(leadId, choice === RELEASE ? null : choice, reason);
      if (!r.ok) { setError(r.error); return; }
      setOpen(false);
      onDone(r.message);
    } catch {
      setError("No se pudo reasignar la cita. Intenta nuevamente.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <OpsButton variant="primary" className="w-full" onClick={() => void start()}>
        Reasignar cita{holderName ? ` de ${holderName}` : ""}
      </OpsButton>
    );
  }

  const ready = options?.ok ? options : null;
  return (
    <section className="space-y-3 rounded-lg bg-wash p-3 text-left" aria-label="Reasignar cita">
      {loading && <p className="text-[13px] text-ink-700">Cargando las asesoras de la tienda…</p>}
      {ready && (
        <>
          <p className="text-[13px] text-ink-700">
            {ready.holder
              ? <>Cita de <strong className="font-semibold text-ink-900">{ready.holder.name}</strong> {ready.followupLabel}. ¿A quién se la pasas?</>
              : <>La cita ({ready.followupLabel}) está suelta. ¿A quién se la pasas?</>}
          </p>
          <fieldset className="space-y-1.5">
            <legend className="sr-only">Asesora</legend>
            {ready.advisors.length === 0 && (
              <p className="text-[13px] text-ink-500">No hay otra asesora con acceso a esta tienda.</p>
            )}
            {ready.advisors.map((a) => (
              <label key={a.id} className="flex cursor-pointer items-center gap-2 rounded-md bg-white px-3 py-2 text-[13px] shadow-control ring-1 ring-line pointer-coarse:min-h-11">
                <input type="radio" name={`reassign-${leadId}`} value={a.id} checked={choice === a.id} onChange={() => setChoice(a.id)} />
                <span className="min-w-0 flex-1 truncate text-ink-900">{a.name}</span>
                {a.online && <Badge tone="ok">En línea</Badge>}
              </label>
            ))}
            {!ready.released && (
              <label className="flex cursor-pointer items-center gap-2 rounded-md bg-white px-3 py-2 text-[13px] shadow-control ring-1 ring-line pointer-coarse:min-h-11">
                <input type="radio" name={`reassign-${leadId}`} value={RELEASE} checked={choice === RELEASE} onChange={() => setChoice(RELEASE)} />
                <span className="text-ink-900">Soltarla: que la tome quien le toque en el reparto</span>
              </label>
            )}
          </fieldset>
          <label className="block text-[13px] text-ink-700">
            Motivo <span className="text-ink-500">(opcional)</span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              placeholder="Ej.: no vino hoy"
              className={`${FIELD} mt-1`}
            />
          </label>
        </>
      )}
      {error && <Banner tone="crit" role="alert">{error}</Banner>}
      <div className="flex gap-2">
        <OpsButton variant="primary" className="flex-1" disabled={!ready || !choice || saving} onClick={() => void save()}>
          {saving ? "Reasignando…" : choice === RELEASE ? "Soltar la cita" : "Reasignar"}
        </OpsButton>
        <OpsButton className="flex-1" disabled={saving} onClick={() => setOpen(false)}>
          Cancelar
        </OpsButton>
      </div>
    </section>
  );
}

/**
 * En la ficha: «Cita con X». Quien coordina abre cualquier lead sin que la cita
 * la frene, así que es acá donde ve con quién está y la puede reasignar. Para
 * las asesoras, dice hasta cuándo es de la otra. Sin cita ajena, no se muestra.
 */
export function LeadAppointmentNotice({ leadId }: { leadId: string }) {
  const [notice, setNotice] = useState<{ leadId: string; value: Notice | null } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadLeadAppointmentNotice(leadId).then(
      (value) => { if (alive) setNotice({ leadId, value }); },
      () => {},
    );
    return () => { alive = false; };
  }, [leadId]);

  if (done) return <Banner tone="ok" role="status" title="Cita reasignada">{done}</Banner>;
  const n = notice?.leadId === leadId ? notice.value : null;
  if (!n) return null;
  return (
    <Banner tone="info" title={`Cita con ${n.holderName} ${n.followupLabel}`}>
      <p>
        {n.byReply
          ? `La clienta acaba de escribir: el lead es de ${n.holderName} hasta ${n.releasesLabel}.`
          : `Las demás asesoras no lo pueden tomar hasta ${n.releasesLabel}, o 10 minutos después de que la clienta escriba.`}
      </p>
      {n.canReassign && (
        <div className="mt-2 max-w-sm">
          <LeadReassignButton leadId={leadId} holderName={n.holderName} onDone={setDone} />
        </div>
      )}
    </Banner>
  );
}
