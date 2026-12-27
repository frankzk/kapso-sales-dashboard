// Las marcas con flujos de correo (MOM §46.8). Hoy solo Kenku: Aurela tiene pocos
// formularios y no tiene un dominio de correo verificado en Resend. Una marca se
// suma aquí, con sus 8 banners en `public/email/`.

import type { FlowBrand } from "@/lib/email-flow-templates";

interface BrandConfig extends Omit<FlowBrand, "bannerBase"> {
  bannerPrefix: string;
  /** Categorías que no se recomiendan en un correo (productos íntimos). */
  hiddenCategories: readonly string[];
  /**
   * Fotos limpias por id de producto (`public/email/`). La foto principal de la tienda suele ser un anuncio, con un botón
   * «Compra ahora» dibujado y promesas de salud que no van en un correo.
   */
  photos: Readonly<Record<string, string>>;
}

const KENKU_PHOTO = (name: string) => `kenku-serie-2026-12-f-${name}.jpg`;

const BRANDS: Record<string, BrandConfig> = {
  "kenku.pe": {
    name: "Kenku",
    from: "Kenku <hola@kenku.pe>",
    replyTo: "gaby@kenku.pe",
    siteUrl: "https://kenku.pe",
    whatsapp: "51929941451",
    bannerPrefix: "kenku-flujo-",
    hiddenCategories: ["cuidado-intimo"],
    photos: {
      "1938": KENKU_PHOTO("semilla"),
      "2012": KENKU_PHOTO("cayenne"),
      "1973": KENKU_PHOTO("natto"),
      "1140": KENKU_PHOTO("nails"),
      "1944": KENKU_PHOTO("cobre"),
      "1958": KENKU_PHOTO("ceylon"),
      "2020": KENKU_PHOTO("higado"),
      "13994": KENKU_PHOTO("drenaje"),
      "15250": KENKU_PHOTO("b12"),
      "1680": KENKU_PHOTO("focus"),
      "1722": KENKU_PHOTO("focus"),
      "1682": KENKU_PHOTO("clean15"),
      "1708": KENKU_PHOTO("clean15"),
      "1914": KENKU_PHOTO("magnesio"),
      "2030": KENKU_PHOTO("sugar"),
      "137": KENKU_PHOTO("pantera"),
    },
  },
};

export type FlowBrandConfig = FlowBrand & { hiddenCategories: readonly string[]; /** Dirección completa de la foto limpia, por id de producto. */ photos: Readonly<Record<string, string>> };

/** La marca de una tienda por su dominio; null si no tiene flujos de correo. */
export function flowBrandFor(siteUrl: string | null | undefined, kaptaUrl: string): FlowBrandConfig | null {
  let host = "";
  try {
    host = new URL(siteUrl ?? "").host.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
  const b = BRANDS[host];
  if (!b) return null;
  const { bannerPrefix, photos, ...rest } = b;
  return {
    ...rest,
    bannerBase: `${kaptaUrl}/email/${bannerPrefix}`,
    photos: Object.fromEntries(Object.entries(photos).map(([id, file]) => [id, `${kaptaUrl}/email/${file}`])),
  };
}
