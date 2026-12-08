"use client";

// «Tu cliente respondió» (owner, 16-11-2026; 0351, MOM «Bloques por asesora»).
// Cuando la clienta escribe después de que esta asesora agendó «Volver a
// llamar», el lead vuelve a ser solo suyo 10 minutos desde el mensaje. Este
// aviso se lo dice esté donde esté en Kapta, con la cuenta atrás de esos 10
// minutos y un botón para abrir el lead. Lee cada 15 s con la pestaña visible,
// en la misma vuelta que el aviso de Yapes (`listAdvisorAlerts`,
// lib/advisor-alerts-feed.ts, 02-12-2026); el apartado lo decide la base, el aviso solo avisa.
//
// En la misma pila, «Te devolvió la llamada» (owner, 08-12-2026, lib/lead-callback.ts): la clienta que ella llamó
// devolvió la llamada a la central y nadie contestó. Sale mientras el lead sigue en «Atender ahora» por eso (2 h).

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { CallbackReturn } from "@/lib/callback-returns";
import type { MissedCallAlert } from "@/lib/advisor-alerts";
import { listAdvisorAlerts } from "@/lib/leads-read-client";
import { advisorAlertsFeed } from "@/lib/advisor-alerts-feed";
import { beep } from "@/components/yape-alerts";
import { CallbackReturnStack, keyOf, missedKeyOf } from "@/components/callback-return-stack";

export function CallbackReturnAlerts({ enabled = true }: { enabled?: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState<CallbackReturn[]>([]);
  const [missed, setMissed] = useState<MissedCallAlert[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const dismissed = useRef<Set<string>>(new Set());
  const known = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      setMissed([]);
      return;
    }
    // La vuelta compartida con el aviso de Yapes. `null` = un error pasajero:
    // se queda lo que había y se reintenta en la siguiente.
    return advisorAlertsFeed(listAdvisorAlerts).subscribe(({ callbacks: next, missedCalls }) => {
      const keys: string[] = [];
      let fresh = false;
      if (next) {
        const visible = next.filter((item) => !dismissed.current.has(keyOf(item)));
        fresh ||= visible.some((item) => !known.current.has(keyOf(item)));
        keys.push(...visible.map(keyOf));
        setItems(visible);
      }
      if (missedCalls) {
        const visible = missedCalls.filter((item) => !dismissed.current.has(missedKeyOf(item)));
        fresh ||= visible.some((item) => !known.current.has(missedKeyOf(item)));
        keys.push(...visible.map(missedKeyOf));
        setMissed(visible);
      }
      if (!next && !missedCalls) return;
      if (fresh) beep();
      known.current = new Set(keys);
    });
  }, [enabled]);

  // La cuenta atrás corre solo mientras hay algo que contar.
  useEffect(() => {
    if (!items.length) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [items.length]);

  const live = items.filter((item) => Date.parse(item.reservedUntil) > now);
  if (!enabled || (!live.length && !missed.length)) return null;

  function dismiss(item: CallbackReturn) {
    dismissed.current.add(keyOf(item));
    setItems((list) => list.filter((x) => keyOf(x) !== keyOf(item)));
  }

  function open(item: CallbackReturn) {
    dismiss(item);
    // `oid` sella esta pulsación (la cola solo cumple una orden de abrir una vez).
    router.push(`/dashboard/leads?store=${item.storeId}&view=${item.view}&open=${item.id}&oid=${Date.now()}`);
  }

  function dismissMissed(item: MissedCallAlert) {
    dismissed.current.add(missedKeyOf(item));
    setMissed((list) => list.filter((x) => missedKeyOf(x) !== missedKeyOf(item)));
  }

  function openMissed(item: MissedCallAlert) {
    dismissMissed(item);
    router.push(`/dashboard/leads?store=${item.storeId}&view=handoff&open=${item.id}&oid=${Date.now()}`);
  }

  return (
    <CallbackReturnStack
      items={live}
      missed={missed}
      now={now}
      onOpen={open}
      onDismiss={dismiss}
      onOpenMissed={openMissed}
      onDismissMissed={dismissMissed}
    />
  );
}
