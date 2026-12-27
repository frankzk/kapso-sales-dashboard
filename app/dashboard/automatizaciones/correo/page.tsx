import { EmptyState } from "@/components/ui";
import { Banner } from "@/components/ops-ui";
import { EmailFlowsPanel } from "@/components/email-flows-panel";
import { ResendPanel } from "@/components/resend-panel";
import { createAdminSupabase } from "@/lib/db";
import { loadEmailFlows } from "@/lib/email-flows-server";
import { loadResendPanel } from "@/lib/resend-marketing-server";

// Automatizaciones › Correo · Resend (MOM §46): la clave de Resend, los correos
// automáticos «sin pedido» y «con pedido» (§46.8), y la subida de los clientes
// que aceptaron publicidad en Shopify, por tienda y por su último pedido. Las
// campañas se arman y se envían en Resend. Entra quien tiene
// `automations.manage`.

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export default async function CorreoPage() {
  let data: Awaited<ReturnType<typeof loadResendPanel>>;
  let flows: Awaited<ReturnType<typeof loadEmailFlows>>;
  try {
    data = await loadResendPanel();
    // Solo las tiendas que la persona ve: salen de la lectura con RLS de arriba.
    flows = await loadEmailFlows(
      createAdminSupabase(),
      data.orgs.flatMap((o) => o.stores.map((s) => ({ id: s.id, name: s.name, org_id: o.id }))),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return <EmptyState title="No pudimos cargar Correo · Resend">{`${message} Recarga la página.`}</EmptyState>;
  }
  if (data.denied) {
    return (
      <EmptyState title="Acceso restringido">
        Conectar Resend es del dueño, o de quien él autorice en Equipo («Automatizaciones»).
      </EmptyState>
    );
  }
  if (data.migrationMissing) {
    return (
      <EmptyState title="Falta la migración 0355">
        Hay que aplicar la migración 0355 (correo con Resend) en la base antes de conectar Resend.
      </EmptyState>
    );
  }
  const writable = process.env.VERCEL_ENV === "production";
  return (
    <ResendPanel orgs={data.orgs} writable={writable}>
      {flows.migrationMissing ? (
        <Banner tone="warn" title="Falta la migración 0392">
          Hay que aplicarla en la base para usar los correos automáticos.
        </Banner>
      ) : (
        <EmailFlowsPanel stores={flows.stores} writable={writable} />
      )}
    </ResendPanel>
  );
}
