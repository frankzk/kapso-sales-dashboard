// Resumen diario del gasto en Meta por correo (owner, 14-12-2026, MOM §17.8): «Escalar: X · Reducir: Y · Por asignar:
// S/ N», con la acción de cada producto, los anuncios con fatiga y las campañas que gastan sin producto. Puro: arma el
// asunto, el HTML y el texto con el CPA por producto ya calculado (el mismo del tablero, rango «3 días»).

import { campaignAssigned, type StoreProductCpa } from "@/lib/producto-cpa";
import { fatigueText } from "@/lib/ad-fatigue";

export interface DigestStore {
  storeId: string;
  name: string;
  /** El CPA por producto de la tienda, o null si no se pudo calcular (`error` dice por qué). */
  data: StoreProductCpa | null;
  error: string | null;
}

export interface AdsDigest {
  subject: string;
  html: string;
  text: string;
  counts: { escalar: number; reducir: number; unassigned: number; fatigued: number };
}

/** Cuántas campañas por asignar se nombran. */
const MAX_UNASSIGNED = 5;

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function dayLabel(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ""}`;
}
export function windowLabel(w: { from: string; to: string }): string {
  return w.from === w.to ? dayLabel(w.from) : `${dayLabel(w.from)} al ${dayLabel(w.to)}`;
}

function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat("es-PE", { style: "currency", currency, maximumFractionDigits: 0 }).format(n).replace(/ /g, " ");
  } catch {
    return `${currency} ${Math.round(n)}`;
  }
}
const pct = (n: number) => `${Math.round(n * 1000) / 10} %`;
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plain = (t: string) => t.replace(/ /g, " ");

interface StoreSummary {
  escalar: StoreProductCpa["rows"];
  reducir: StoreProductCpa["rows"];
  mantener: StoreProductCpa["rows"];
  fatigued: { ad: string; product: string; text: string }[];
  unassigned: StoreProductCpa["campaigns"];
  unassignedSpend: number;
}

function summarize(data: StoreProductCpa): StoreSummary {
  const unassigned = data.campaigns.filter((c) => !campaignAssigned(c) && c.spend > 0).sort((a, b) => b.spend - a.spend);
  return {
    escalar: data.rows.filter((r) => r.signal === "escalar"),
    reducir: data.rows.filter((r) => r.signal === "reducir"),
    mantener: data.rows.filter((r) => r.signal === "mantener"),
    fatigued: data.rows.flatMap((r) =>
      r.byAd.filter((l) => l.fatigue).map((l) => ({ ad: l.name ?? l.id, product: r.title, text: fatigueText(l.fatigue!) })),
    ),
    unassigned,
    unassignedSpend: Math.max(0, data.spend - data.assignedSpend),
  };
}

/** El correo del día. `siteUrl` sin «/» al final; `range` es el del tablero («3 días»). */
export function adsDigestEmail(input: { stores: readonly DigestStore[]; siteUrl: string; range: { from: string; to: string } }): AdsDigest {
  const counts = { escalar: 0, reducir: 0, unassigned: 0, fatigued: 0 };
  const htmlParts: string[] = [];
  const textParts: string[] = [];
  let windowText = windowLabel(input.range);
  let unassignedMoney = "";

  for (const store of input.stores) {
    const link = `${input.siteUrl}/dashboard/${store.storeId}?from=${input.range.from}&to=${input.range.to}`;
    if (!store.data) {
      htmlParts.push(`<h2 style="font-size:16px;margin:24px 0 4px">${esc(store.name)}</h2><p style="color:#b42318;margin:0">No se pudo calcular: ${esc(store.error ?? "sin datos de gasto en esos días")}.</p>`);
      textParts.push(`${store.name}\nNo se pudo calcular: ${store.error ?? "sin datos de gasto en esos días"}.`);
      continue;
    }
    const d = store.data;
    const cur = d.currency;
    const s = summarize(d);
    windowText = windowLabel(d.window);
    counts.escalar += s.escalar.length;
    counts.reducir += s.reducir.length;
    counts.fatigued += s.fatigued.length;
    counts.unassigned += s.unassignedSpend;
    if (s.unassignedSpend > 0.5) unassignedMoney = money(counts.unassigned, cur);
    const coverage = d.spend > 0 ? d.assignedSpend / d.spend : 0;

    const productLine = (r: StoreProductCpa["rows"][number]) => {
      const ratio = r.ratio != null ? `CPA ÷ ticket ${pct(r.ratio)}` : "sin ventas";
      return { html: `<li style="margin:0 0 8px"><b>${esc(r.title)}</b> · ${money(r.spend, cur)} · ${ratio}${r.action ? `<br><span style="color:#475467">${esc(plain(r.action.text))}</span>` : ""}</li>`, text: `- ${r.title} · ${money(r.spend, cur)} · ${ratio}${r.action ? `\n  ${plain(r.action.text)}` : ""}` };
    };
    const section = (title: string, color: string, rows: StoreProductCpa["rows"]) =>
      rows.length
        ? { html: `<h3 style="font-size:14px;margin:16px 0 6px;color:${color}">${title} (${rows.length})</h3><ul style="padding-left:18px;margin:0">${rows.map((r) => productLine(r).html).join("")}</ul>`, text: `${title} (${rows.length})\n${rows.map((r) => productLine(r).text).join("\n")}` }
        : null;

    const blocks = [
      section("Escalar", "#067647", s.escalar),
      section("Reducir", "#b54708", s.reducir),
    ].filter((b): b is { html: string; text: string } => b != null);
    const mantener = s.mantener.length
      ? { html: `<p style="margin:12px 0 0;color:#475467">Mantener (${s.mantener.length}): ${esc(s.mantener.map((r) => r.title).join(", "))}</p>`, text: `Mantener (${s.mantener.length}): ${s.mantener.map((r) => r.title).join(", ")}` }
      : null;
    const fatigue = s.fatigued.length
      ? { html: `<h3 style="font-size:14px;margin:16px 0 6px;color:#b54708">Anuncios con fatiga (${s.fatigued.length})</h3><ul style="padding-left:18px;margin:0">${s.fatigued.map((f) => `<li style="margin:0 0 8px"><b>${esc(f.ad)}</b> (${esc(f.product)})<br><span style="color:#475467">${esc(f.text)}</span></li>`).join("")}</ul>`, text: `Anuncios con fatiga (${s.fatigued.length})\n${s.fatigued.map((f) => `- ${f.ad} (${f.product})\n  ${f.text}`).join("\n")}` }
      : null;
    const named = s.unassigned.slice(0, MAX_UNASSIGNED);
    const rest = s.unassigned.length - named.length;
    const unassigned = s.unassignedSpend > 0.5
      ? { html: `<h3 style="font-size:14px;margin:16px 0 6px">Por asignar: ${money(s.unassignedSpend, cur)}</h3><p style="margin:0 0 6px;color:#475467">Gasto de campañas sin producto: no entra en ninguna decisión.</p><ul style="padding-left:18px;margin:0">${named.map((c) => `<li style="margin:0 0 4px">${esc(c.campaignName ?? c.campaignId)} · ${money(c.spend, cur)}${c.suggested ? " · Kapta sugiere su producto" : ""}</li>`).join("")}${rest > 0 ? `<li>y ${rest} más</li>` : ""}</ul>`, text: `Por asignar: ${money(s.unassignedSpend, cur)} (campañas sin producto)\n${named.map((c) => `- ${c.campaignName ?? c.campaignId} · ${money(c.spend, cur)}${c.suggested ? " · Kapta sugiere su producto" : ""}`).join("\n")}${rest > 0 ? `\n- y ${rest} más` : ""}` }
      : null;

    const head = `${money(d.spend, cur)} de gasto · ${pct(coverage)} con producto · ${windowLabel(d.window)}`;
    const parts = [...blocks, mantener, fatigue, unassigned].filter((p): p is { html: string; text: string } => p != null);
    htmlParts.push(
      `<h2 style="font-size:16px;margin:24px 0 2px">${esc(store.name)}</h2><p style="margin:0 0 4px;color:#475467">${head}</p>` +
        (parts.length ? parts.map((p) => p.html).join("") : `<p style="margin:8px 0 0;color:#475467">Ningún producto con decisión en esos días.</p>`) +
        `<p style="margin:16px 0 0"><a href="${esc(link)}" style="color:#1f5fe0">Abrir en Kapta</a></p>`,
    );
    textParts.push([`${store.name}`, head, ...(parts.length ? parts.map((p) => p.text) : ["Ningún producto con decisión en esos días."]), `Abrir en Kapta: ${link}`].join("\n\n"));
  }

  const subjectBits = [`escalar ${counts.escalar}`, `reducir ${counts.reducir}`];
  if (unassignedMoney) subjectBits.push(`${unassignedMoney} sin producto`);
  if (counts.fatigued) subjectBits.push(`${counts.fatigued} con fatiga`);
  const subject = `Gasto Meta ${windowText}: ${subjectBits.join(" · ")}`;
  const intro = `Las decisiones del CPA por producto con los últimos días completos (${windowText}). CPA ÷ ticket debajo del 16 %: escalar; más del 19 %: reducir.`;
  const html =
    `<div style="font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#101828;max-width:640px">` +
    `<p style="margin:0 0 4px;font-size:18px;font-weight:600">Gasto en Meta · ${esc(windowText)}</p><p style="margin:0;color:#475467">${esc(intro)}</p>` +
    htmlParts.join(`<hr style="border:0;border-top:1px solid #eaecf0;margin:24px 0 0">`) +
    `<p style="margin:24px 0 0;font-size:12px;color:#667085">Lo manda Kapta cada mañana a los dueños de la organización.</p></div>`;
  const text = [`Gasto en Meta · ${windowText}`, intro, ...textParts, "Lo manda Kapta cada mañana a los dueños de la organización."].join("\n\n");
  return { subject, html, text, counts };
}
