"use client";

// Automatizaciones › Correo · Resend, los flujos (MOM §46.8): encender o apagar «Sin pedido» y «Con pedido», ver cada
// correo, mandarse una prueba, cuántos salieron y el tope del día. Nacen apagados.

import { useActionState } from "react";
import { cn } from "@/components/ui";
import { Badge, OpsButton, opsButtonClass } from "@/components/ops-ui";
import { CARD, CardHeader, HELP, NUMBER_NARROW, ROW } from "@/components/settings-ui";
import { saveFlowCap, sendFlowTest, setEmailFlow, type ResendFormState } from "@/app/dashboard/automatizaciones/correo/actions";
import type { EmailFlowStoreView, EmailFlowView } from "@/lib/email-flows-server";
import { EMAIL_FLOW_LABEL, EMAIL_FLOW_STEPS, FORMS_WITHOUT_CONSENT, type EmailFlow, type EmailFlowStep } from "@/lib/email-flows";

const initial: ResendFormState = {};
const fmt = (n: number) => n.toLocaleString("es-PE");

const ABOUT: Record<EmailFlow, string> = {
  sin_pedido: "A quien deja el formulario de la web a medias y acepta recibir ofertas. Se detiene apenas esa persona pide por la web, por WhatsApp o con una vendedora.",
  con_pedido: "A quien pide en la web y acepta recibir ofertas. Se detiene si el pedido se anula o se devuelve.",
};

function Message({ state }: { state: ResendFormState }) {
  if (state.error) return <p role="alert" className="text-[13px] leading-5 text-crit-fg">{state.error}</p>;
  if (state.notice) return <p role="status" className="text-[13px] leading-5 text-ok-fg">{state.notice}</p>;
  return null;
}

function Hidden({ store, flow }: { store: EmailFlowStoreView; flow: EmailFlow }) {
  return (
    <>
      <input type="hidden" name="org_id" value={store.orgId} />
      <input type="hidden" name="store_id" value={store.storeId} />
      <input type="hidden" name="flow" value={flow} />
    </>
  );
}

function StepRow({ store, view, step, writable }: { store: EmailFlowStoreView; view: EmailFlowView; step: EmailFlowStep; writable: boolean }) {
  const [state, action, pending] = useActionState(sendFlowTest, initial);
  return (
    <li className={cn(ROW, "space-y-2")}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-sm font-medium leading-5 text-ink-900">
            {step.step}. {step.when}
          </p>
          <p className={HELP}>{step.about}</p>
          <p className={cn(HELP, "tabular-nums")}>Enviados en 30 días: {fmt(view.sentByStep[step.step] ?? 0)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={`/dashboard/automatizaciones/correo/flujo?store=${encodeURIComponent(store.storeId)}&flow=${view.flow}&step=${step.step}`}
            target="_blank"
            rel="noreferrer"
            className={opsButtonClass("secondary", "sm", "pointer-coarse:h-11")}
          >
            Ver correo<span className="sr-only"> {step.step} de {EMAIL_FLOW_LABEL[view.flow]}</span>
          </a>
          <form action={action}>
            <Hidden store={store} flow={view.flow} />
            <input type="hidden" name="step" value={step.step} />
            <OpsButton type="submit" variant="ghost" size="sm" disabled={!writable || !store.hasKey || pending} className="pointer-coarse:h-11">
              {pending ? "Enviando…" : "Enviarme una prueba"}
            </OpsButton>
          </form>
        </div>
      </div>
      <Message state={state} />
    </li>
  );
}

function FlowCard({ store, view, writable }: { store: EmailFlowStoreView; view: EmailFlowView; writable: boolean }) {
  const [state, action, pending] = useActionState(setEmailFlow, initial);
  const label = EMAIL_FLOW_LABEL[view.flow];
  const blocked = !store.hasKey ? "Primero guarda la clave de Resend." : view.flow === "sin_pedido" && !store.formsSayConsent ? FORMS_WITHOUT_CONSENT : null;
  return (
    <div className={cn(CARD, "divide-y divide-line")}>
      <CardHeader
        title={`${label} · ${store.brand}`}
        description={ABOUT[view.flow]}
        aside={<Badge tone={view.enabled ? "ok" : "neutral"}>{view.enabled ? "Encendido" : "Apagado"}</Badge>}
      />
      <div className={cn(ROW, "space-y-2")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className={cn(HELP, "tabular-nums")}>
            En camino: <strong>{fmt(view.active)}</strong>
            {view.flow === "sin_pedido" && (
              <>
                {" · "}Pidieron después de un correo: <strong>{fmt(view.ordered)}</strong>
              </>
            )}
          </p>
          <form
            action={action}
            onSubmit={(e) => {
              const ok = window.confirm(
                view.enabled
                  ? `¿Apagar «${label}»? Las ${fmt(view.active)} personas que van a la mitad no reciben más correos.`
                  : `¿Encender «${label}»? Kapta empieza a mandar estos correos a clientes de ${store.brand}.`,
              );
              if (!ok) e.preventDefault();
            }}
          >
            <Hidden store={store} flow={view.flow} />
            <input type="hidden" name="enabled" value={view.enabled ? "0" : "1"} />
            <OpsButton type="submit" variant={view.enabled ? "danger" : "primary"} size="sm" disabled={!writable || pending || (!view.enabled && !!blocked)} className="pointer-coarse:h-11">
              {pending ? "Guardando…" : view.enabled ? "Apagar" : "Encender"}
            </OpsButton>
          </form>
        </div>
        {!view.enabled && blocked && <p className={HELP}>{blocked}</p>}
        <Message state={state} />
      </div>
      <ol className="divide-y divide-line">
        {EMAIL_FLOW_STEPS[view.flow].map((s) => (
          <StepRow key={s.step} store={store} view={view} step={s} writable={writable} />
        ))}
      </ol>
    </div>
  );
}

function CapCard({ store, writable }: { store: EmailFlowStoreView; writable: boolean }) {
  const [state, action, pending] = useActionState(saveFlowCap, initial);
  const id = `flow-cap-${store.orgId}`;
  return (
    <form action={action} className={cn(CARD, ROW, "space-y-2")}>
      <input type="hidden" name="org_id" value={store.orgId} />
      <label htmlFor={id} className="block text-sm font-medium text-ink-900">
        Máximo de correos al día
      </label>
      <div className="flex flex-wrap gap-2">
        <input id={id} name="cap" type="number" inputMode="numeric" min={0} max={20000} required defaultValue={store.dailyCap} disabled={!writable} className={cn(NUMBER_NARROW, "w-28 pointer-coarse:h-11")} />
        <OpsButton type="submit" variant="secondary" disabled={!writable || pending} className="pointer-coarse:h-11">
          {pending ? "Guardando…" : "Guardar"}
        </OpsButton>
      </div>
      <p className={HELP}>El plan gratis de Resend permite 100 al día. Al llegar al tope, los de «Sin pedido» salen primero cuando vuelve a haber cupo.</p>
      <Message state={state} />
    </form>
  );
}

export function EmailFlowsPanel({ stores, writable }: { stores: EmailFlowStoreView[]; writable: boolean }) {
  if (!stores.length) return null;
  const orgs = new Map(stores.map((s) => [s.orgId, s]));
  return (
    <section aria-labelledby="flujos-correo" className="space-y-4">
      <div className="space-y-1">
        <h2 id="flujos-correo" className="text-base font-semibold text-ink-900">Correos automáticos</h2>
        <p className={HELP}>
          Salen de 8 a. m. a 10 p. m., solos y de uno en uno. Quien se da de baja, está en la Lista negra o ya no aplica no recibe nada.
        </p>
      </div>
      {stores.flatMap((s) => s.flows.map((f) => <FlowCard key={`${s.storeId}-${f.flow}`} store={s} view={f} writable={writable} />))}
      {[...orgs.values()].map((s) => (
        <CapCard key={s.orgId} store={s} writable={writable} />
      ))}
    </section>
  );
}
