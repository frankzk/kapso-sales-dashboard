// Supabase clients. SERVER-ONLY module — do not import from client components.
//   - createServerSupabase(): RLS-scoped, reads the user session from cookies.
//     Use in Server Components, Route Handlers and Server Actions for reads.
//   - createAdminSupabase(): service-role, BYPASSES RLS. Use only in trusted
//     ingestion paths (webhooks, cron) for writes.

import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { SESSION_FETCH_TIMEOUT_MS, fetchWithTimeout } from "@/lib/fetch-timeout";

/**
 * Contexto de servicio (14-12-2026): dentro de `asService` (lib/service-context.ts), `createServerSupabase()` devuelve
 * el cliente de servicio. Lo usa SOLO un cron ya autorizado con su secreto (el resumen diario del gasto,
 * lib/ads-digest-server.ts) para leer con las MISMAS funciones del tablero, sin sesión de usuario. Fuera de
 * `asService` nada cambia. El contexto vive en su propio módulo de servidor y se publica con un símbolo global: este
 * archivo también lo procesa el empaquetador del navegador, que no admite `node:async_hooks`.
 */
export const SERVICE_CONTEXT_KEY = Symbol.for("kapta.serviceContext");

/** ¿Estamos dentro de `asService`? */
export function inServiceContext(): boolean {
  const ctx = (globalThis as Record<symbol, { getStore(): unknown } | undefined>)[SERVICE_CONTEXT_KEY];
  return ctx?.getStore() === true;
}

/** RLS-scoped client bound to the current request's auth cookies. */
export async function createServerSupabase(): Promise<SupabaseClient> {
  if (inServiceContext()) return createAdminSupabase();
  // Imported dynamically so that admin-only consumers (cron, webhooks, tests)
  // can use createAdminSupabase() without pulling in the next/headers runtime.
  const { cookies } = await import("next/headers");
  const cookieStore = await cookies();
  return createServerClient(env.supabaseUrl(), env.supabaseAnonKey(), {
    // Una respuesta perdida no cuelga la página cinco minutos (lib/fetch-timeout.ts).
    global: { fetch: fetchWithTimeout(SESSION_FETCH_TIMEOUT_MS) },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component where cookies are read-only.
          // Session refresh is handled by middleware, so this is safe to ignore.
        }
      },
    },
  });
}

let _admin: SupabaseClient | null = null;

/** Service-role client. Bypasses RLS — keep to server-side ingestion only. */
export function createAdminSupabase(): SupabaseClient {
  if (_admin) return _admin;
  _admin = createClient(env.supabaseUrl(), env.serviceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _admin;
}
