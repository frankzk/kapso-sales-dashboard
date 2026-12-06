// Los dos avisos flotantes de la asesora en una sola lectura (owner, 02-12-2026: «se está saturando el
// sistema»): los Yapes por verificar ofrecidos a ella (`components/yape-alerts.tsx`) y «Tu cliente
// respondió» (`components/callback-return-alerts.tsx`). Antes cada aviso leía por su lado cada 15 s.
//
// Los trae `listAdvisorAlerts` (app/dashboard/leads/actions.ts) y los reparte
// `lib/advisor-alerts-feed.ts`, una vuelta por pestaña para los dos avisos.

import type { CallbackReturn } from "@/lib/callback-returns";

/** Un Yape/Shalom por verificar ofrecido a esta asesora. Es `YapeAlert` de las acciones de Leads. */
export interface AdvisorYapeAlert {
  id: string;
  storeId: string;
  name: string | null;
  phone: string;
  cartSummary: string | null;
  handoffContext: string | null;
  lastInboundAt: string | null;
}

/** Lo que trae una vuelta. `null` en una parte = esa lectura falló: su aviso se queda con lo que tenía. */
export interface AdvisorAlerts {
  yape: AdvisorYapeAlert[] | null;
  callbacks: CallbackReturn[] | null;
}

/** Cada cuánto se pregunta, con la pestaña visible. Es el mismo ritmo que tenía cada aviso. */
export const ADVISOR_ALERTS_POLL_MS = 15_000;
