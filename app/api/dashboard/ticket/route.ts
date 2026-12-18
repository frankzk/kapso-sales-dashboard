import { NextResponse, type NextRequest } from "next/server";
import { getAccessibleStores, getOriginRows, getUserRoleSummary } from "@/lib/access";
import { ticketHistory, ticketPeriods, ticketSpan, type TicketHistoryResponse } from "@/lib/ticket-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// El panel «Ticket promedio» del Consolidado (MOM §17.4): el ticket de ayer, 3,
// 7, 30 y 90 días, este mes y los tres meses anteriores de las tiendas que ve
// quien pregunta (`?tienda=<id>` en la vista de una tienda). Lo pide el panel
// al abrirse, no la página: el Consolidado no espera por él. Las mismas puertas
// que la página y que «Cómo van las ventas».
export async function GET(req: NextRequest) {
  const tienda = req.nextUrl.searchParams.get("tienda");
  if (tienda && !UUID.test(tienda)) return NextResponse.json({ error: "Tienda inválida." }, { status: 400 });
  const [role, accessible] = await Promise.all([getUserRoleSummary(), getAccessibleStores()]);
  const stores = tienda ? accessible.filter((s) => s.id === tienda) : accessible;
  if (role.isVendedoraOnly || role.isRiderOnly || !stores.length) {
    return NextResponse.json({ error: "Sin acceso a las ventas." }, { status: 403 });
  }
  try {
    // El calendario de la primera tienda, como los chips del periodo.
    const timezone = stores[0]!.timezone;
    const periods = ticketPeriods(timezone, new Date().toISOString());
    const res = await getOriginRows(
      stores.map((s) => s.id),
      ticketSpan(periods),
    );
    const name = (id: string) => stores.find((s) => s.id === id)?.name ?? "una de las tiendas";
    const body: TicketHistoryResponse =
      res.status === "ok"
        ? {
            status: "ok",
            rows: ticketHistory(res.rows, res.plan, periods, name),
            notCounted: [...res.plan.excluded, ...res.plan.later.map((l) => l.storeId)].map(name),
            timezone,
          }
        : res.status === "error"
          ? { status: "error", message: res.message }
          : { status: res.status };
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("No se pudo leer el ticket por periodo", error);
    return NextResponse.json({ error: "No se pudo leer el ticket por periodo." }, { status: 500 });
  }
}
