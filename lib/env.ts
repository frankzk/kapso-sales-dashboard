// Centralised, lazily-evaluated environment access. Functions (not eager
// constants) so importing this module never throws during build when a given
// secret is absent — it only throws at the call site that actually needs it.

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

export const env = {
  // --- public (safe for browser) ---
  supabaseUrl: () => required("NEXT_PUBLIC_SUPABASE_URL"),
  supabaseAnonKey: () => required("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
  siteUrl: () =>
    (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, ""),

  // --- server-only secrets ---
  serviceRoleKey: () => required("SUPABASE_SERVICE_ROLE_KEY"),
  encryptionKey: () => required("ENCRYPTION_KEY"),
  cronSecret: () => required("CRON_SECRET"),

  // --- Agente de voz (MOM §11.8). La cuenta de Zadarma es una para todas las
  //     tiendas; cada tienda elige su número de agente y su extensión en
  //     `stores.voice_recovery_*`. `voiceToolsSecret` es el que el agente de
  //     xAI manda en cada tool. Se recortan por lo mismo que SWAYP_TOKEN: un
  //     espacio pegado en Vercel da 401 siempre y no se ve. ---
  zadarmaKey: () => required("ZADARMA_KEY").trim(),
  zadarmaSecret: () => required("ZADARMA_SECRET").trim(),
  voiceToolsSecret: () => required("VOICE_TOOLS_SECRET").trim(),
  // Opcional: el secreto propio del agente de ElevenLabs, para no compartir ni
  // rotar el de xAI. Vacío = solo vale VOICE_TOOLS_SECRET.
  voiceToolsSecretElevenLabs: () => (process.env.VOICE_TOOLS_SECRET_ELEVENLABS ?? "").trim(),
  // «Agente Telnyx» (MOM §11.8): la segunda línea que compite con Zadarma.
  // TELNYX_FROM_NUMBER es el número de Telnyx que ve la clienta y TELNYX_XAI_SIP_URI
  // la puerta SIP de ese número en xAI. VOICE_TELNYX_SHARE es el % de las
  // llamadas del barrido que van por Telnyx (0 = solo pruebas).
  telnyxApiKey: () => required("TELNYX_API_KEY").trim(),
  telnyxPublicKey: () => required("TELNYX_PUBLIC_KEY").trim(),
  telnyxConnectionId: () => required("TELNYX_CONNECTION_ID").trim(),
  telnyxFromNumber: () => required("TELNYX_FROM_NUMBER").trim(),
  telnyxXaiSipUri: () => required("TELNYX_XAI_SIP_URI").trim(),
  // El Agente ElevenLabs (mismo guion, otro motor) entra por esta puerta SIP.
  // Opcional: sin ella, la línea Telnyx solo ofrece Grok.
  telnyxElevenLabsSipUri: () => (process.env.TELNYX_ELEVENLABS_SIP_URI ?? "").trim(),
  voiceTelnyxShare: () => {
    const n = Number((process.env.VOICE_TELNYX_SHARE ?? "0").trim());
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  },
  // % de las llamadas reales del barrido para el Agente ElevenLabs (Telnyx +
  // ElevenLabs). 0 o vacío = no recibe llamadas reales.
  voiceElevenLabsShare: () => {
    const n = Number((process.env.VOICE_ELEVENLABS_SHARE ?? "0").trim());
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  },

  // Llamar desde la computadora (MOM §8.5): la conexión SIP «de credenciales» de
  // Telnyx por la que salen las llamadas del navegador. Vacía = el botón no
  // aparece. TELNYX_WEBRTC_FROM_NUMBER es el número que ve la clienta; vacío =
  // el mismo del Agente Telnyx. Cambiarlo es cambiar esta variable, nada más.
  telnyxWebrtcConnectionId: () => (process.env.TELNYX_WEBRTC_CONNECTION_ID ?? "").trim(),
  telnyxWebrtcFromNumber: () =>
    (process.env.TELNYX_WEBRTC_FROM_NUMBER || process.env.TELNYX_FROM_NUMBER || "").trim(),

  // «Llamar con Anura» (fase 1, Click2Dial): el token de Click2Dial de la
  // central de Anura (Integraciones → Click 2 Dial). Una central para la org.
  // Vacío = no aparece nada de Anura. Se limpian comillas, «Bearer » y
  // espacios pegados al copiarlo del panel. Nunca sale del servidor.
  anuraClick2DialToken: () =>
    (process.env.ANURA_CLICK2DIAL_TOKEN ?? "")
      .trim()
      .replace(/^["']+|["']+$/g, "")
      .replace(/^bearer\s+/i, "")
      .replace(/\s+/g, ""),
  // La organización dueña de esa central. El token es uno solo para toda la
  // plataforma: con este valor, ninguna otra org puede llamar con él (ni ve
  // el botón ni la sección de Ajustes). Vacío = cualquier org (hoy hay una).
  anuraOrgId: () => (process.env.ANURA_ORG_ID ?? "").trim().toLowerCase(),
  // Hosts extra de los que se bajan grabaciones, además de anura.pe,
  // anura.com.pe y anura.com.ar (separados por comas). Vacío = solo esos.
  anuraRecordingHosts: () =>
    (process.env.ANURA_RECORDING_HOSTS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

  // Número propio del Agente Telnyx (el `?agente=` de su agente en xAI), para
  // que llame a la vez que Daaph. Vacío = comparte número y turno con Daaph.
  voiceAgentNumberTelnyx: () => (process.env.VOICE_AGENT_NUMBER_TELNYX ?? "").trim(),

  // Agente de voz para leads (MOM §33): un agente de ElevenLabs APARTE del de
  // Reproprovincia. TELNYX_LEADS_SIP_URI es su puerta SIP (el número importado
  // en ElevenLabs y asignado a ESE agente); sin ella el agente de leads no
  // llama. TELNYX_LEADS_FROM_NUMBER es el número que ve el lead; vacío = el
  // mismo del Agente Telnyx. VOICE_LEADS_TOOLS_SECRET firma su inicio de
  // conversación y sus tools, y NO abre las de Reproprovincia (ni al revés).
  telnyxLeadsSipUri: () => (process.env.TELNYX_LEADS_SIP_URI ?? "").trim(),
  telnyxLeadsFromNumber: () => (process.env.TELNYX_LEADS_FROM_NUMBER || process.env.TELNYX_FROM_NUMBER || "").trim(),
  voiceLeadsToolsSecret: () => (process.env.VOICE_LEADS_TOOLS_SECRET ?? "").trim(),
  // Secreto HMAC del webhook «post-call» de ElevenLabs (transcripción, duración
  // y costo de cada conversación). Vacío = Kapta rechaza esos avisos.
  elevenLabsWebhookSecret: () => (process.env.ELEVENLABS_WEBHOOK_SECRET ?? "").trim(),

  // --- non-secret runtime config ---
  shopifyApiVersion: () => process.env.SHOPIFY_API_VERSION ?? "2025-01",
  kapsoApiBase: () =>
    (process.env.KAPSO_API_BASE ?? "https://api.kapso.ai/platform/v1").replace(/\/$/, ""),

  // --- Yape voucher vision check (optional; enables reading a silent voucher
  //     image instead of firing the alert on any screenshot). Without a key the
  //     detector stays text/caption-only (the safe default). Model is
  //     configurable so cost can be tuned (e.g. a cheaper model for this simple
  //     per-image classification) without a redeploy of code. ---
  anthropicApiKey: () => process.env.ANTHROPIC_API_KEY ?? "",
  anthropicApiBase: () =>
    (process.env.ANTHROPIC_API_BASE ?? "https://api.anthropic.com").replace(/\/$/, ""),
  // Modelo de visión (comprobantes Yape y hojas de liquidación fotografiadas).
  // Sonnet 5 lee una captura o un cuaderno con solvencia y cuesta bastante menos
  // que Opus, que es lo que importa cuando esto corre una vez por comprobante.
  // Se puede subir de gama con YAPE_VISION_MODEL sin tocar código.
  yapeVisionModel: () => process.env.YAPE_VISION_MODEL ?? "claude-sonnet-5",

  // --- Master de Pedidos: desde qué fecha traer los pedidos de Shopify que no
  //     son del bot. Sin esto la reconciliación pagina hasta el primer pedido de
  //     la tienda, que puede ser años atrás. Es una fecha (YYYY-MM-DD) y se
  //     puede mover sin redesplegar código. ---
  ordersSyncFrom: () => {
    const raw = (process.env.ORDERS_SYNC_FROM ?? "2026-06-01").trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "2026-06-01";
  },
  yapeVisionEnabled: () => Boolean(process.env.ANTHROPIC_API_KEY),

  // --- Swayp (ex-Fenix) last-mile API. The token is issued by hand per
  //     integrator and there is NO login endpoint, so it can't be refreshed
  //     programmatically: when it stops working a human has to request a new
  //     one. `swaypEnabled` gates the whole integration so the manual guide
  //     flow keeps working untouched while this is unconfigured. ---
  swaypApiBase: () =>
    (process.env.SWAYP_API_BASE ?? "https://us-central1-swayp-staging.cloudfunctions.net/api")
      .replace(/\/$/, ""),
  //     Se recortan los tres valores, por lo mismo que SHALOM_API_KEY más abajo:
  //     pegar un secreto en el panel de Vercel arrastra un espacio o un salto de
  //     línea con muchísima facilidad y Vercel no los limpia. Acá duele el doble,
  //     porque el webhook compara el token con un filtro de longitud previo: un
  //     solo carácter invisible da 401 SIEMPRE, y del lado de Swayp es
  //     indistinguible de haber copiado mal el token. Ya pasó en producción con
  //     Shalom; no hay razón para repetirlo.
  swaypToken: () => required("SWAYP_TOKEN").trim(),
  swaypEmail: () => required("SWAYP_EMAIL").trim(),
  swaypWebhookToken: () => (process.env.SWAYP_WEBHOOK_TOKEN ?? "").trim(),
  /** JSON: ciudad de cobertura → datos de la bodega remitente. Ver lib/swayp-guide.ts. */
  swaypSenders: () => process.env.SWAYP_SENDERS ?? "",
  /**
   * Comercio dentro de Swayp. Su documentación lo marca obligatorio al crear
   * guía; el entorno de pruebas lo acepta ausente. Devuelve null si no está
   * configurado o no es un número positivo, y entonces no se manda —mejor eso
   * que mandar un 0 o un NaN, que Swayp interpretaría como un comercio.
   */
  swaypIdBusiness: () => {
    const n = Number(process.env.SWAYP_ID_BUSINESS ?? "");
    return Number.isFinite(n) && n > 0 ? n : null;
  },
  swaypEnabled: () => Boolean(process.env.SWAYP_TOKEN && process.env.SWAYP_EMAIL),

  // --- Aliclik: API de integración (crear guías desde el Master) ---
  //     La documentación solo publica el host de DESARROLLO, así que la base es
  //     obligatoriamente configurable: pasar a producción no puede exigir un
  //     redespliegue de código.
  aliclikApiBase: () =>
    (process.env.ALICLIK_API_BASE ?? "https://api.aliclik-dev.com").replace(/\/$/, ""),
  //     Interruptor global de ESCRITURA hacia Aliclik. Apagado por defecto:
  //     crear una guía es irreversible y con ventanas de cancelación estrictas,
  //     así que hacen falta dos llaves deliberadas (esta y stores.aliclik_enabled)
  //     para que salga una sola petición.
  aliclikWriteEnabled: () => process.env.ALICLIK_WRITE_ENABLED === "true",
  // --- GF Courier por API (MOM §29.17). Dos llaves, como Aliclik: esta y stores.gf_courier_enabled. ---
  gfCourierWriteEnabled: () => process.env.GF_COURIER_WRITE_ENABLED === "true",
  // --- Pedirle la ubicación al agente de IA (Grok) por la API de xAI (MOM §42.13, 0377). ---
  //     XAI_API_KEY: la clave de la API de xAI. KAPTA_AGENT_TOKEN: un token `kagt_` del
  //     conector (Automatizaciones › Agente de IA) con pedidos.leer, conversaciones.leer y
  //     pedidos.nota, con el que Grok entra a Kapta. XAI_LOCATION_MODEL: el modelo (opcional).
  xaiApiKey: () => process.env.XAI_API_KEY?.trim() || null,
  kaptaAgentToken: () => process.env.KAPTA_AGENT_TOKEN?.trim() || null,
  xaiLocationModel: () => process.env.XAI_LOCATION_MODEL?.trim() || "grok-4.3",
  //     Por dónde salen las peticiones a Aliclik.
  //
  //     `edge` ES EL VALOR POR DEFECTO, y no es una preferencia: la salida
  //     directa NO FUNCIONA. Cloudflare desafía las peticiones que salen de las
  //     funciones Node (IPs de centro de datos de AWS) y devuelve 403 sin que
  //     lleguen nunca a Aliclik — comprobado desde Virginia y desde São Paulo.
  //     Saliendo por el runtime Edge, que corre en otra red, la misma petición
  //     con el mismo token responde 200. Ver app/api/internal/aliclik-egress.
  //
  //     `ALICLIK_EGRESS=direct` vuelve a la salida directa, para el día en que
  //     Aliclik ajuste su WAF y se quiera quitar el salto intermedio.
  aliclikEgress: (): "direct" | "edge" =>
    process.env.ALICLIK_EGRESS === "direct" ? "direct" : "edge",

  // --- Shalom: wrapper de api.shalom-api-peru.com (crear preguías) ---
  //     La API key es de la cuenta de Kapso, NO del cliente: una sola sirve para
  //     todas las tiendas, y por eso vive en el entorno y no en `stores`. Lo que
  //     sí es por tienda son las credenciales de pro.shalom.pe, que identifican
  //     la cuenta que emite la guía (y que pueden repetirse entre tiendas).
  //
  //     Tiene fecha de vencimiento: cuando caduca, TODAS las tiendas dejan de
  //     poder crear guías a la vez. Renovarla es cambiar esta variable, sin tocar
  //     la configuración de ninguna tienda.
  //
  //     Se recorta el valor: pegar un secreto en el panel de Vercel arrastra un
  //     espacio o un salto de línea con muchísima facilidad, y Vercel no los
  //     limpia. Sin el trim ese blanco viaja dentro de la cabecera y Shalom
  //     responde «api key inválida» — un 401 idéntico al de una key caducada,
  //     que manda a pedirle una nueva al proveedor para arreglar un espacio.
  //     Pasó en producción, y despistó justamente porque la sonda del repo sí
  //     recortaba: la misma key funcionaba desde la terminal y fallaba aquí.
  shalomApiKey: () => (process.env.SHALOM_API_KEY ?? "").trim(),
  shalomApiBase: () =>
    (process.env.SHALOM_API_BASE ?? "https://api.shalom-api-peru.com").trim().replace(/\/$/, ""),
  shalomConfigured: () => Boolean((process.env.SHALOM_API_KEY ?? "").trim()),

  // --- Olva: rastreo por la llamada de su página pública (lib/olva/client.ts) ---
  //     Olva no tiene API para clientes. Su página de seguimiento llama a
  //     `reports.olvaexpress.pe` con una apikey fija embebida en el JavaScript
  //     que baja cualquier visitante. Es de Olva, no nuestra: la pueden rotar
  //     sin avisar, y ese día el cron reporta 401/403 y no toca estados. Se
  //     recorta por lo mismo que la de Shalom: un espacio pegado en Vercel es
  //     un 401 indistinguible de una key rotada.
  olvaTrackingApiKey: () => (process.env.OLVA_TRACKING_APIKEY ?? "").trim(),
  olvaTrackingApiBase: () =>
    (process.env.OLVA_TRACKING_API_BASE ?? "https://reports.olvaexpress.pe").trim().replace(/\/$/, ""),
  olvaTrackingConfigured: () => Boolean((process.env.OLVA_TRACKING_APIKEY ?? "").trim()),
  //     Secreto del escenario de Make que reenvía los correos de registro de
  //     Olva con su rótulo en PDF (/api/webhooks/olva-email, MOM §12). Sin él
  //     el endpoint no acepta nada.
  olvaEmailWebhookSecret: () => (process.env.OLVA_EMAIL_WEBHOOK_SECRET ?? "").trim(),
  //     Secreto del escenario de Make que reenvía el reporte de movimientos de
  //     Yape Empresa (notificaciones@yape.pe, /api/webhooks/yape-movements,
  //     MOM §16.2). Sin él el endpoint no acepta nada: lo que entra por ahí
  //     VALIDA pagos.
  yapeMovementsWebhookSecret: () => (process.env.YAPE_MOVEMENTS_WEBHOOK_SECRET ?? "").trim(),

  // --- Chatby (white-label de uChat): "Live Chat Webhook" ---
  //     Secreto compartido que Chatby manda en la cabecera personalizada del
  //     webhook. Es UNO SOLO para las dos tiendas, y no por descuido: Chatby
  //     configura este webhook por CUENTA, no por bot, y la cuenta cubre Aurela
  //     y Kenku. Rompe la convención de secreto-por-tienda del resto de los
  //     webhooks (Kapso, Shopify), donde existe para que un dueño de tienda no
  //     pueda inyectar datos en otra. Acá las dos tiendas son del mismo dueño y
  //     del mismo panel de Chatby, así que ese riesgo no aplica — pero conviene
  //     que quede escrito, porque la excepción no se ve leyendo la ruta.
  //
  //     Se recorta por lo mismo que SHALOM_API_KEY y SWAYP_TOKEN: se pega a mano
  //     en dos paneles distintos y un blanco invisible da 401 siempre.
  chatbyWebhookSecret: () => (process.env.CHATBY_WEBHOOK_SECRET ?? "").trim(),
  //     La clave de la API de Chatby para leer la conversación de la clienta en
  //     la ficha del pedido (MOM §25, «Chatby», 26-10-2026). Es la clave
  //     «KAPTA» del bot (app.chatby.io/settings#/api → «Create API Token», solo
  //     «Manage Flow»), aparte de la de Make para poder revocarla sola. Chatby
  //     no tiene claves de solo lectura:
  //     Kapta solo hace los dos GET de lib/chatby-api.ts. Vacía = la pestaña
  //     dice que falta conectar Chatby. Solo servidor.
  chatbyApiKey: () => (process.env.CHATBY_API_KEY ?? "").trim(),

  // --- Google Geocoding API: coordenada por dirección (PILOTO, 02-11-2026,
  //     docs/kapta/geocodificacion-propuesta.md). Hoy solo la usa el botón de
  //     Ajustes que mide el geocodificador contra los pins ya puestos por una
  //     persona; no escribe nada. La clave es de la cuenta de Google Cloud del
  //     owner, restringida a Geocoding API y con tope de gasto. Vacía = el botón
  //     dice que falta y no se llama a Google. Solo servidor: nunca se manda al
  //     navegador ni se escribe en el registro. Se recorta por lo mismo que
  //     SHALOM_API_KEY: un blanco pegado en Vercel da REQUEST_DENIED siempre.
  googleGeocodingApiKey: () => (process.env.GOOGLE_GEOCODING_API_KEY ?? "").trim(),
  googleGeocodingConfigured: () => Boolean((process.env.GOOGLE_GEOCODING_API_KEY ?? "").trim()),

  // --- Webhooks de página de Facebook e Instagram (sonda de comentarios) ---
  //
  // SON DOS COSAS DISTINTAS Y SE OLVIDA UNA:
  //
  //   · META_APP_SECRET firma cada entrega. Es el "App Secret" de la app de Meta
  //     —el mismo que ya usa la Marketing API—, y con él se recalcula el HMAC del
  //     cuerpo para comprobar que la entrega es de Meta y llegó intacta.
  //   · META_WEBHOOK_VERIFY_TOKEN es un valor que INVENTAS y tecleas en el panel
  //     de Meta al dar de alta la URL. Solo sirve para el apretón de manos
  //     inicial; sin él, Meta nunca activa la suscripción y no llega nada nunca.
  //
  // Se recortan por lo mismo que CHATBY_WEBHOOK_SECRET y SHALOM_API_KEY: se
  // pegan a mano entre dos paneles y un blanco invisible da 401 siempre — que es
  // indistinguible de haberlos copiado mal.
  metaAppSecret: () => (process.env.META_APP_SECRET ?? "").trim(),
  metaWebhookVerifyToken: () => (process.env.META_WEBHOOK_VERIFY_TOKEN ?? "").trim(),

  // --- Flow.cl: pasarela de pagos (cobro del adelanto por link) ---
  //
  // AQUÍ NO HAY SECRETOS, Y NO POR DESCUIDO. La apiKey y el secretKey de Flow
  // viven en `stores` cifrados (migración 0161), como los de Shopify y Kapso.
  // Una cuenta de Flow no es configuración: es dónde CAE EL DINERO —está atada
  // a un RUC y a una cuenta bancaria—, así que dos tiendas de distinto titular
  // no pueden compartirla. Una variable global aquí sería una invitación a que
  // una tienda nueva cobrara en el banco de otra sin que nadie se entere.
  //
  // Solo queda la base del API, que no es secreta. El sandbox es una CUENTA
  // distinta con credenciales distintas, no un modo: apuntar aquí al sandbox
  // con llaves de producción da «apiKey not found».
  flowclApiBase: () =>
    (process.env.FLOWCL_API_BASE ?? "https://www.flow.cl/api").trim().replace(/\/$/, ""),

  // --- Shopify OAuth app (optional; enables "Install on Shopify") ---
  shopifyAppApiKey: () => process.env.SHOPIFY_APP_API_KEY ?? "",
  shopifyAppApiSecret: () => process.env.SHOPIFY_APP_API_SECRET ?? "",
  shopifyOAuthConfigured: () =>
    Boolean(process.env.SHOPIFY_APP_API_KEY && process.env.SHOPIFY_APP_API_SECRET),

  // --- App de Shopify para tiendas cliente (MOM §29.15.1) ---
  // Segunda app, pública y oculta, que pasa por la revisión de Shopify. La de
  // arriba sigue siendo la de Aurela y Kenku: el método de distribución no se
  // cambia una vez elegido, así que no se reutiliza.
  shopifyClientAppApiKey: () => (process.env.SHOPIFY_CLIENT_APP_API_KEY ?? "").trim(),
  shopifyClientAppApiSecret: () => (process.env.SHOPIFY_CLIENT_APP_API_SECRET ?? "").trim(),
  shopifyClientAppConfigured: () =>
    Boolean(
      (process.env.SHOPIFY_CLIENT_APP_API_KEY ?? "").trim() &&
        (process.env.SHOPIFY_CLIENT_APP_API_SECRET ?? "").trim(),
    ),
};
