"use client";

// La pantalla del motorizado cuando no carga (30-12-2026): sin esto, una base que no responde le decía «pide vincular
// tu ficha» o le enseñaba el día sin rutas (lib/base-unavailable.ts).
import { useEffect } from "react";
import { ScreenError } from "@/components/base-unavailable-notice";

export default function RepartoError({ error, unstable_retry }: { error: Error & { digest?: string }; unstable_retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return <ScreenError error={error} retry={unstable_retry} fullPage />;
}
