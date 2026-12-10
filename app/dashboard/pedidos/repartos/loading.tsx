import { Skeleton } from "@/components/ops-ui";

// Mientras llega el día: la misma forma que el tablero, en `wash`.
export default function RepartosDiaLoading() {
  return (
    <div className="mx-auto max-w-[80rem] space-y-4" aria-busy="true" aria-label="Cargando los repartos del día">
      <div>
        <h1 className="text-[28px] font-bold leading-9 tracking-[-0.01em] text-ink-900">Repartos del día</h1>
        <Skeleton className="mt-2 h-4 w-80 max-w-full rounded" />
      </div>
      <Skeleton className="h-8 w-96 max-w-full rounded-md" />
      <Skeleton className="h-12 w-full rounded-none border-b border-line bg-transparent" />
      <div className="overflow-hidden rounded-lg bg-white shadow-control ring-1 ring-line">
        <div className="space-y-3 px-5 py-5">
          <Skeleton className="h-5 w-48 rounded" />
          <Skeleton className="h-4 w-full rounded-sm" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-6 border-t border-line px-5 py-4 md:grid-cols-[12rem_minmax(0,1fr)]">
            <Skeleton className="h-16 w-36 rounded" />
            <div className="space-y-2">
              <Skeleton className="h-6 w-full rounded" />
              <Skeleton className="h-6 w-11/12 rounded" />
              <Skeleton className="h-6 w-3/4 rounded" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
