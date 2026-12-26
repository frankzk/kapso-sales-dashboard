// Traduce un envío del dashboard al payload de POST /v2/guias.
//
// Todo acá es PURO y testeable: el llamador (la server action) hace la llamada
// de red. Así el mapeo —que es donde están los errores caros, porque un campo
// mal puesto manda un paquete a otra dirección— se prueba sin tocar la API.
//
// Datos del remitente
// -------------------
// Swayp pide los datos de la bodega de origen en CADA guía, y no los tenemos en
// la base: son de Kenku, no de Swayp. Van en la env var SWAYP_SENDERS como un
// JSON de ciudad de cobertura → remitente, para poder activar producción sin
// tocar código:
//
//   SWAYP_SENDERS='{"arequipa":{"nombre":"Kenku","nit":"20600000000",
//     "direccion":"Av. Ejercito 123","telefono":"959000000","email":"ventas@kenku.pe"},
//     "cusco":{...}}'
//
// Una ciudad sin remitente configurado NO puede crear guías por API — el
// llamador cae al alta manual. Es deliberado: es preferible eso a inventar una
// dirección de recogida.

import { z } from "zod";
import { fenixWarehouseKey } from "@/lib/shipments";
import { UBIGEO_BY_CITY, resolveUbigeo, warehouseUbigeo } from "@/lib/ubigeo";
import type { SwaypCreateGuideInput } from "@/lib/swayp";
import {
  buildProductos,
  contenidoDeProductos,
  juntaObservaciones,
  resumenLegible,
  type SwaypProducto,
} from "@/lib/swayp-productos";

/** Dimensiones por defecto. La base no guarda peso ni medidas por producto, y
 *  Swayp los exige; verificado que acepta estos valores. Ajustables por env sin
 *  redeploy si la tarifa lo amerita. */
export const DEFAULT_PACKAGE = { peso: "1", largo: "15", alto: "15", ancho: "15" } as const;

/** DNI del destinatario. `nitDestinatario` es obligatorio para Swayp pero no lo
 *  capturamos: verificado que acepta este placeholder. Si algún día Swayp exige
 *  un DNI real, esto es lo único que hay que cambiar (más capturarlo en la UI). */
export const PLACEHOLDER_NIT = "00000000";

const senderSchema = z.object({
  nombre: z.string().min(1),
  /**
   * RUC del remitente. OPCIONAL y puede ir vacío: el `curl` de ejemplo que
   * mandó Swayp el 14-09-2026 lleva `"nitRemitente": ""`, así que exigirlo era
   * una regla nuestra y no de ellos.
   *
   * Importa porque `parseSenders` valida ciudad por ciudad y descarta en
   * silencio la que no pase: una bodega escrita sin RUC quedaba fuera, y el
   * aviso decía «No hay bodega Swayp configurada para …» sin insinuar que el
   * problema era este campo. Una ciudad perdida por una regla inventada es
   * peor que un RUC vacío que a Swayp no le molesta.
   */
  nit: z.string().default(""),
  direccion: z.string().min(5),
  telefono: z.string().min(1),
  /** Teléfono con el que el mensajero coordina la recogida; por defecto el mismo. */
  telefonoRecogida: z.string().min(1).optional(),
  email: z.string().min(3),
  /**
   * Id de la bodega en Swayp (`idWarehouse`). Va acá y no en otra variable
   * porque el remitente YA describe la bodega de origen: son el mismo hecho, y
   * separarlos sería dejar dos sitios que pueden discrepar.
   *
   * Importa desde que hay más de una bodega. Con una sola, Swayp podía deducirla
   * del ubigeo de origen; con cuatro ya no siempre: **Juliaca y Puno comparten
   * bodega** (`211101`), así que el ubigeo solo no la distingue. Sin este campo
   * es Swayp quien elige, y si elige mal descuenta del inventario de otra ciudad
   * — un fallo silencioso, como el de `idBusiness`.
   *
   * `coerce` porque en un JSON escrito a mano un id llega tan fácil como 132 o
   * como "132", y rechazar la segunda forma no protege de nada.
   */
  idWarehouse: z.coerce.number().int().positive().optional(),
});

export type SwaypSender = z.infer<typeof senderSchema>;

/**
 * Parsea SWAYP_SENDERS. Devuelve {} ante JSON inválido en vez de lanzar: un
 * error de configuración no debe tumbar la página de envíos, sólo desactivar
 * la creación por API (que cae al alta manual).
 *
 * SE VALIDA CIUDAD POR CIUDAD, no el objeto entero. Con `z.record` una sola
 * entrada mal escrita tiraba TODAS: un dedazo configurando Trujillo dejaba a
 * Arequipa sin API sin que nadie relacionara una cosa con la otra. Con una
 * bodega el riesgo era teórico; con cuatro —Arequipa, Trujillo, Juliaca-Puno y
 * Piura— es cuestión de tiempo. Ahora la ciudad rota se cae sola y las demás
 * siguen despachando, que es la conducta que el propio comentario de arriba
 * prometía.
 */
export function parseSenders(raw: string | undefined): Record<string, SwaypSender> {
  if (!raw?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  const out: Record<string, SwaypSender> = {};
  for (const [city, value] of Object.entries(parsed as Record<string, unknown>)) {
    const sender = senderSchema.safeParse(value);
    if (sender.success) out[city] = sender.data;
  }
  return out;
}

export interface BuildGuideInput {
  /** Ciudad de cobertura normalizada del envío (shipments.city). */
  city: string;
  /** Distrito del destino (shipments.district). */
  district: string | null | undefined;
  customerName: string | null | undefined;
  customerPhone: string | null | undefined;
  address1: string | null | undefined;
  /** Referencia / complemento (shipments.delivery_reference). */
  reference?: string | null;
  /** Líneas del pedido: alimentan `contenido` y, vía el mapa, `productos`. */
  lineItems: Array<{ title: string; quantity: number; sku?: string | null }>;
  /**
   * SKU de Shopify (normalizado) → código de barras de Swayp. Sale de
   * `swayp_sku_map`.
   *
   * EL MAPA ES EL INTERRUPTOR. Vacío o ausente, la guía sale como hasta hoy, sin
   * `productos`: una tienda que todavía no ha vinculado nada no tiene por qué
   * dejar de crear guías de golpe el día del despliegue. Con al menos una
   * entrada, la función está en marcha y un producto sin vincular RECHAZA la
   * guía nombrándolo — a partir de ahí un hueco es un hueco, y esconderlo
   * dejaría unas guías descontando stock y otras no, sin que se note.
   */
  skuMap?: Map<string, { codbar: string; nombre?: string | null }>;
  /** Monto a cobrar contra entrega. 0 si el envío no lleva recaudo. */
  codAmount: number;
  /** Fecha de despacho, ISO 8601. Opcional. */
  dispatchDateIso?: string | null;
  observaciones?: string | null;
  senders: Record<string, SwaypSender>;
  /**
   * Comercio dentro de Swayp (`SWAYP_ID_BUSINESS`). Su documentación lo marca
   * OBLIGATORIO en `POST /v2/guias`, pero el entorno de pruebas acepta la guía
   * sin él —comprobado—, así que acá es opcional: exigirlo rompería lo que hoy
   * funciona sin avisar de nada nuevo.
   *
   * Conviene configurarlo igual. La cuenta agrupa más de un comercio
   * (AURELA/KENKU) y sin este campo es Swayp quien decide a cuál se atribuye la
   * guía: si acierta, no nos enteramos; si se equivoca, tampoco. Un fallo por
   * campo faltante sería ruidoso; una atribución equivocada es silenciosa.
   */
  idBusiness?: number | null;
}

export type BuildGuideResult =
  | { ok: true; input: SwaypCreateGuideInput }
  | { ok: false; error: string };

/** «2 x Cápsulas, 1 x Pulsera» — la nomenclatura que pide Swayp. */
export function buildContenido(lineItems: Array<{ title: string; quantity: number }>): string {
  return lineItems
    .filter((li) => li.title?.trim())
    .map((li) => `${Math.max(1, li.quantity || 1)} x ${li.title.trim()}`)
    .join(", ");
}

/**
 * ¿Esta ciudad emite guía por API, o va por el Excel?
 *
 * PARA QUÉ. El drawer avisaba «Se generará automáticamente una nueva guía
 * Fenix» sin decir por cuál de los dos caminos: la operadora apretaba sin saber
 * si el número lo iba a poner Swayp o si tendría que cargar la guía a mano
 * después, y se enteraba recién en el aviso posterior.
 *
 * SON LAS DOS PRIMERAS REJAS DE `buildSwaypGuideInput`, y a propósito: bodega
 * configurada y ciudad con cobertura. Las que dependen del envío concreto
 * —dirección, distrito, teléfono— NO se miran acá, porque esto responde «¿esta
 * ciudad va por API?» y no «¿esta guía va a salir?». La segunda no se puede
 * prometer: la API puede rechazar el envío o no responder, y por eso el aviso
 * dice que si falla queda con código local.
 *
 * `test/swayp-guide.test.ts` fija que las dos funciones no puedan discrepar.
 */
/**
 * ¿Este número tiene la forma de una guía EMITIDA POR SWAYP?
 *
 * Swayp numera con dígitos —hoy la serie `5000…`— y es el único número que su
 * panel reconoce. Los que acuñábamos nosotros son `<pedido><DDMMYYYY>`, o sea
 * `#KP13166415092026`, y llevan el `#` del nombre del pedido delante.
 *
 * Medido sobre 90 días antes de exigirlo: 62 guías con forma Swayp (todas
 * `5000…`), 598 con forma nuestra (`#…`) y 3 de julio con `KP…` sin almohadilla.
 * Un `^\d{6,}$` separa las dos familias sin tocar ninguna guía buena.
 *
 * NO valida que la guía exista en Swayp —eso solo lo sabe Swayp— sino que el
 * número no sea uno de los nuestros. Sirve para la puerta donde la operadora
 * escribe a mano el número que sacó de su panel.
 */
export function esNumeroDeGuiaSwayp(code: string | null | undefined): boolean {
  return /^\d{6,}$/.test((code ?? "").trim());
}

export function esCiudadPorApiSwayp(
  city: string,
  senders: Record<string, SwaypSender>,
): boolean {
  return !!senders[city] && !!warehouseUbigeo(city);
}

/** Una fila del cuadro «Bodegas Swayp» de la pantalla de Stock. */
export interface BodegaSwaypResumen {
  city: string;
  /** Hay remitente válido en `SWAYP_SENDERS`. */
  configurada: boolean;
  /** Configurada Y con ubigeo de bodega: la ciudad emite por API. */
  porApi: boolean;
  nombre: string | null;
  direccion: string | null;
  telefono: string | null;
  email: string | null;
  nit: string | null;
  idWarehouse: number | null;
}

/**
 * Qué bodegas están configuradas y con qué datos, ciudad por ciudad.
 *
 * PARA QUÉ. `SWAYP_SENDERS` vive en Vercel como variable **Secret**: de sólo
 * escritura, no se puede volver a leer. Y `parseSenders` descarta en silencio
 * la ciudad que no valide. Juntas, esas dos cosas hacían que la única forma de
 * saber qué había configurado fuera romperlo: editar la variable a ciegas y
 * mirar si Arequipa seguía emitiendo. Este cuadro lee lo que la app realmente
 * ve, que es lo único que cuenta.
 *
 * Devuelve TODAS las ciudades de la cobertura, no sólo las configuradas: la
 * ausencia es el dato («Juliaca: sin bodega → Excel»).
 */
export function resumenDeBodegas(
  senders: Record<string, SwaypSender>,
  ciudades: readonly string[],
): BodegaSwaypResumen[] {
  const todas = [...new Set([...ciudades, ...Object.keys(senders)])];
  return todas.map((city) => {
    const s = senders[city];
    return {
      city,
      configurada: !!s,
      porApi: esCiudadPorApiSwayp(city, senders),
      nombre: s?.nombre ?? null,
      direccion: s?.direccion ?? null,
      telefono: s?.telefono ?? null,
      email: s?.email ?? null,
      nit: s ? s.nit : null,
      idWarehouse: s?.idWarehouse ?? null,
    };
  });
}

/**
 * Arma el payload de creación, o explica por qué no se puede.
 *
 * Cada validación de acá existe porque la API la rechaza (y una guía rechazada
 * a mitad del flujo es peor que no intentarla): las direcciones deben tener 5+
 * caracteres, el ubigeo del destino debe ser EXACTO —un fallback al cercado
 * mandaría el paquete al distrito equivocado sin avisar— y el origen tiene que
 * ser la bodega de la misma ciudad, porque Swayp sólo cubre pares intra-ciudad.
 */
export function buildSwaypGuideInput(b: BuildGuideInput): BuildGuideResult {
  // Ciudad vacía es «no sé a dónde va», no «esa ciudad no está habilitada». Sin
  // esta reja el motivo salía como «No hay bodega Swayp configurada para .» —con
  // el punto pegado a la nada— y el aviso que lee la operadora no decía nada.
  // Pasó con #KP131632: guía manual y nadie supo por qué hasta mirar la base.
  if (!b.city.trim()) {
    return { ok: false, error: "No se pudo determinar la ciudad de destino del envío." };
  }

  // UNA SATÉLITE SIN BODEGA PROPIA SALE DE LA QUE LA ATIENDE. La cobertura y el
  // stock ya traducen «chupaca» a Huancayo (`fenixWarehouseKey`); aquí se buscaba
  // una bodega llamada «chupaca» y la guía fallaba con la ficha en «Swayp ok»
  // (#KP210314, 26-12-2026). Puno y el Callao tienen su propio destino y su
  // propio remitente: siguen con el suyo.
  const city = UBIGEO_BY_CITY[b.city] ? b.city : fenixWarehouseKey(b.city);

  const sender = b.senders[city];
  if (!sender) {
    return { ok: false, error: `No hay bodega Swayp configurada para ${b.city}.` };
  }

  const origen = warehouseUbigeo(city);
  if (!origen) return { ok: false, error: `${b.city} no es una ciudad con cobertura Swayp.` };

  const destino = resolveUbigeo(city, b.district);
  if (!destino) return { ok: false, error: `${b.city} no es una ciudad con cobertura Swayp.` };
  if (!destino.exact) {
    return {
      ok: false,
      error: `No se pudo identificar el distrito «${b.district ?? ""}» en ${city}; un ubigeo aproximado desviaría el paquete.`,
    };
  }

  const direccion = (b.address1 ?? "").trim();
  if (direccion.length < 5) {
    return { ok: false, error: "La dirección de entrega es muy corta (mínimo 5 caracteres)." };
  }

  const nombre = (b.customerName ?? "").trim();
  if (!nombre) return { ok: false, error: "El envío no tiene nombre del destinatario." };

  const telefono = (b.customerPhone ?? "").trim();
  if (!telefono) return { ok: false, error: "El envío no tiene teléfono del destinatario." };

  // Los productos por CÓDIGO: en `productos[]` y también dentro de `contenido`.
  //
  // LOS DOS, y no uno u otro. `contenido` es obligatorio y es el texto que el
  // mensajero lee en la guía; `productos[]` es lo que Swayp usa para descontar
  // el stock por código en vez de buscar por nombre —«tiende a ser inestable
  // porque se busca por nombre y no por código», dicho por ellos—.
  //
  // `productos[]` estuvo sin mandarse mientras hubo duda de si lo procesaban:
  // no está en su documentación, y un 400 por un campo desconocido dejaría al
  // envío sin guía. El 14-09-2026 mandaron un `curl` suyo que lo incluye, así
  // que la duda se cerró. Ver `SwaypCreateGuideInput.productos`.
  //
  // El formato de `contenido` es el que pidieron por escrito: «CANTIDAD X SKU
  // … con el match exacto del sku». Nada más, porque no conocemos la gramática
  // de su buscador.
  let contenido: string;
  let resumen: string | null = null;
  let productos: SwaypProducto[] | null = null;
  if (b.skuMap && b.skuMap.size > 0) {
    const armados = buildProductos(b.lineItems, b.skuMap);
    if (!armados.ok) {
      return {
        ok: false,
        // Singular cuando falta uno: es el caso normal —se vinculan de a poco— y
        // «Mápealos» sobre un solo producto se lee como si faltaran varios.
        error:
          `Falta vincular a Swayp: ${armados.faltan.join(", ")}. ` +
          `${armados.faltan.length === 1 ? "Mápealo" : "Mápealos"} en Catálogo de productos.`,
      };
    }
    contenido = contenidoDeProductos(armados.productos);
    resumen = resumenLegible(armados.productos);
    productos = armados.productos;
  } else {
    // Sin mapeo se sigue mandando el título, como hasta hoy. Es la vía que su
    // propio desarrollador llama inestable —«se busca por nombre y no por
    // código»—, y por eso es el respaldo y no el camino.
    contenido = buildContenido(b.lineItems);
  }
  if (!contenido) return { ok: false, error: "El pedido no tiene productos para declarar." };

  const observaciones = juntaObservaciones(resumen, b.observaciones);

  const cod = Number.isFinite(b.codAmount) ? Math.max(0, b.codAmount) : 0;
  const valor = String(cod || 1); // valorDeclarado no puede ser 0

  return {
    ok: true,
    input: {
      nombreRemitente: sender.nombre,
      nitRemitente: sender.nit,
      direccionRemitente: sender.direccion,
      telefonoRemitente: sender.telefono,
      telefonoRecogida: sender.telefonoRecogida ?? sender.telefono,
      emailRemitente: sender.email,
      ciudadRemitente: origen,

      nombreDestinatario: nombre,
      nitDestinatario: PLACEHOLDER_NIT,
      direccionDestinatario: direccion,
      // Swayp PEGA adicionalDireccion al final de direccionDestinatario sin
      // separador — verificado sobre una guía real, que quedó como
      // "Calle Misti 100PRUEBA DE INTEGRACION". El separador va acá para que el
      // mensajero lea una dirección entendible.
      ...(b.reference?.trim() ? { adicionalDireccion: ` - ${b.reference.trim()}` } : {}),
      telefonoDestinatario: telefono,
      // No guardamos email del cliente; el del remitente asegura que las
      // notificaciones de Swayp lleguen a alguien que las lea.
      emailDestinatario: sender.email,
      ciudadDestinatario: destino.code,

      contenido,
      ...(productos?.length ? { productos } : {}),
      ...(sender.idWarehouse ? { idWarehouse: sender.idWarehouse } : {}),
      ...(Number.isFinite(b.idBusiness) && Number(b.idBusiness) > 0
        ? { idBusiness: Number(b.idBusiness) }
        : {}),
      ...(observaciones ? { observaciones } : {}),
      ...(b.dispatchDateIso ? { fechaEntrega: b.dispatchDateIso } : {}),

      ...DEFAULT_PACKAGE,
      valorDeclarado: valor,
      valorRecaudo: String(cod),
    },
  };
}
