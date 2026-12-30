"use client";

// Una pantalla del panel que falla al cargar: el menú queda en su sitio y aquí se dice qué pasó. Si fue la base, se
// reintenta sola (30-12-2026, lib/base-unavailable.ts). La falla del layout mismo la dice el layout.
import { useEffect } from "react";
import { ScreenError } from "@/components/base-unavailable-notice";

export default function DashboardError({ error, unstable_retry }: { error: Error & { digest?: string }; unstable_retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return <ScreenError error={error} retry={unstable_retry} />;
}
