// «Ya no quiero recibir correos» de los flujos (MOM §46.8). PÚBLICA A PROPÓSITO: quien llega aquí es una clienta desde
// su correo, sin cuenta en Kapta; `proxy.ts` solo protege `/dashboard`. Abrirla no da de baja a nadie: los antivirus
// abren los enlaces de los correos. La baja es el botón.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { emailOptOut, lookupEmailOptOut } from "@/lib/email-flows-server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Correos", robots: { index: false, follow: false } };

export default async function BajaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const info = await lookupEmailOptOut(token);

  async function confirmar() {
    "use server";
    await emailOptOut(token);
    redirect(`/correo/baja/${encodeURIComponent(token)}`);
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-12 text-slate-800">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        {!info ? (
          <>
            <h1 className="text-xl font-semibold">Este enlace no sirve</h1>
            <p className="mt-3 text-base leading-6 text-slate-600">
              {token === "prueba"
                ? "Es el enlace de un correo de prueba. En un correo real, aquí se confirma la baja."
                : "Abre de nuevo el enlace desde el último correo que recibiste."}
            </p>
          </>
        ) : info.done ? (
          <>
            <h1 className="text-xl font-semibold">Listo, ya no te escribiremos</h1>
            <p className="mt-3 text-base leading-6 text-slate-600">
              No recibirás más correos con novedades de {info.brand}. Si haces un pedido, te seguimos avisando por WhatsApp.
            </p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-semibold">¿Dejar de recibir correos de {info.brand}?</h1>
            <p className="mt-3 text-base leading-6 text-slate-600">
              No recibirás más novedades ni ofertas por correo. Si haces un pedido, te seguimos avisando por WhatsApp.
            </p>
            <form action={confirmar} className="mt-5">
              <button
                type="submit"
                className="h-12 w-full rounded-lg bg-slate-900 px-4 text-base font-semibold text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
              >
                Dejar de recibir correos
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
