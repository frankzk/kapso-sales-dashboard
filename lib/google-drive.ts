// Leer una carpeta de Google Drive con la cuenta de servicio de Kapta (la misma
// de Sheets, `URPI_GOOGLE_*`), para «Publicar videos» (MOM §17.9). Solo
// lectura y solo servidor: lista los videos y las imágenes de una carpeta y
// baja un tramo de bytes de un archivo. No usa la sesión de Google de nadie.
//
// La carpeta tiene que estar compartida como lector con el correo de la cuenta
// de servicio, o como «cualquier persona con el enlace».

import { createSign } from "node:crypto";
import { urpiGoogleClientEmail, urpiGoogleConfigured, urpiGooglePrivateKey } from "./urpi-google-sheets";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const VIDEO_NAME = /\.(mp4|mov|m4v|avi|mkv|webm)$/i;
const IMAGE_NAME = /\.(jpe?g|png|webp)$/i;
const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const FOLDER_MIME = "application/vnd.google-apps.folder";

export type DriveMediaType = "video" | "image";

/** Un video o una imagen de la carpeta. */
export interface DriveMedia {
  id: string;
  name: string;
  mediaType: DriveMediaType;
  /** Bytes. */
  size: number;
  mimeType: string;
  /** Medidas y duración según Drive. null: Drive no las dio (aún lo procesa, o no reconoce el formato). */
  width: number | null;
  height: number | null;
  /** Solo de un video. */
  durationMs: number | null;
}

/** Una carpeta que está dentro de otra. */
export interface DriveSubfolder {
  id: string;
  name: string;
  /** Cuándo cambió por última vez (ISO); null si Drive no lo dio. */
  modifiedTime: string | null;
}

export interface DriveFolder {
  id: string;
  name: string;
  /** Los videos y las imágenes, juntos y por nombre. */
  files: DriveMedia[];
  /** Los de `files` que son videos. */
  videos: DriveMedia[];
  /** Archivos de la carpeta que no son ni una cosa ni la otra (o subcarpetas): no se publican. */
  skipped: number;
  /** Ids pedidos que no están en la carpeta, o que no son un video ni una imagen. */
  missing: string[];
  /** true: la carpeta tiene más archivos de los que se leen; `files` no está completo. */
  truncated: boolean;
  /** Las carpetas que hay justo dentro, por nombre. Lo que tienen no se lee ni se publica. */
  subfolders: DriveSubfolder[];
}

export interface DriveOpts {
  fetchImpl?: typeof fetch;
}

/** Fallo de Drive con un mensaje ya escrito para la persona. */
export class DriveError extends Error {
  constructor(message: string, readonly transient = false) {
    super(message);
    this.name = "DriveError";
  }
}

export function driveConfigured(): boolean {
  return urpiGoogleConfigured();
}

/** El correo con el que hay que compartir la carpeta; null si Google no está conectado. */
export function driveShareEmail(): string | null {
  const raw = process.env.URPI_GOOGLE_CLIENT_EMAIL;
  return raw ? urpiGoogleClientEmail(raw) || null : null;
}

/**
 * El id de la carpeta, del enlace que se copia de Drive o del id pelado. PURA.
 * Acepta `/drive/folders/<id>`, `/drive/u/1/folders/<id>` y `?id=<id>`.
 */
export function parseDriveFolderId(input: string): string | null {
  const text = String(input ?? "").trim();
  if (!text) return null;
  const ID = /^[A-Za-z0-9_-]{15,120}$/;
  if (ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!/(^|\.)google\.com$/i.test(url.hostname)) return null;
  const fromPath = url.pathname.match(/\/folders\/([A-Za-z0-9_-]{15,120})(?:\/|$)/)?.[1];
  const candidate = fromPath ?? url.searchParams.get("id") ?? "";
  return ID.test(candidate) ? candidate : null;
}

let cached: { token: string; expiresAt: number } | null = null;

/** Token de lectura de Drive de la cuenta de servicio. Se reutiliza hasta poco antes de vencer. */
export async function driveAccessToken(opts?: DriveOpts): Promise<string> {
  if (!driveConfigured()) throw new DriveError("La conexión de Google de Kapta no está configurada (URPI_GOOGLE_CLIENT_EMAIL y URPI_GOOGLE_PRIVATE_KEY).");
  if (cached && cached.expiresAt > Date.now() + 120_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const assertion = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: urpiGoogleClientEmail(process.env.URPI_GOOGLE_CLIENT_EMAIL!),
    scope: DRIVE_SCOPE,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })}`;
  let signature: string;
  try {
    signature = createSign("RSA-SHA256").update(assertion).sign(urpiGooglePrivateKey(process.env.URPI_GOOGLE_PRIVATE_KEY!), "base64url");
  } catch {
    throw new DriveError("No se pudo leer la clave de la conexión de Google (URPI_GOOGLE_PRIVATE_KEY).");
  }
  const doFetch = opts?.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${assertion}.${signature}` }),
    });
  } catch {
    throw new DriveError("No se pudo conectar con Google.", true);
  }
  const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !body?.access_token) throw new DriveError("Google rechazó la conexión de Kapta. Revisa sus credenciales.");
  cached = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}

/** Solo para las pruebas: olvida el token guardado. */
export function resetDriveTokenCache(): void {
  cached = null;
}

/** Qué decirle a la persona cuando Drive responde con error. PURA. */
export function driveErrorMessage(status: number, body: unknown, shareEmail: string | null): { message: string; transient: boolean } {
  const error = (body as { error?: { message?: string; errors?: { reason?: string }[] } } | null)?.error;
  const reason = error?.errors?.[0]?.reason ?? "";
  const detail = typeof error?.message === "string" ? error.message : "";
  if (status === 403 && (reason === "accessNotConfigured" || /has not been used in project|is disabled/i.test(detail))) {
    const link = detail.match(/https:\/\/console\.developers\.google\.com\/\S+/)?.[0]?.replace(/[.)]+$/, "");
    return {
      message: `La API de Google Drive no está activada en el proyecto de Google de la conexión de Kapta. Actívala${link ? ` en ${link}` : " en Google Cloud (APIs y servicios → Google Drive API)"} y vuelve a intentar en unos minutos.`,
      transient: false,
    };
  }
  if (status === 404 || (status === 403 && /insufficient|permission|notFound/i.test(`${reason} ${detail}`))) {
    return {
      message: `La conexión de Google de Kapta no ve esto en Drive. Comparte la carpeta como lector con ${shareEmail ?? "la cuenta de integración"}, o ponla como «cualquier persona con el enlace», y vuelve a intentar.`,
      transient: false,
    };
  }
  if (status === 429 || status >= 500 || /rateLimitExceeded|userRateLimitExceeded/.test(reason)) {
    return { message: "Google Drive está ocupado. Vuelve a intentar en un momento.", transient: true };
  }
  return { message: `Google Drive respondió ${status}${detail ? `: ${detail}` : ""}.`, transient: false };
}

async function driveGet(url: string, token: string, opts: DriveOpts | undefined, headers?: Record<string, string>, timeoutMs = 20_000): Promise<Response> {
  const doFetch = opts?.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, { headers: { Authorization: `Bearer ${token}`, ...headers }, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new DriveError("No se pudo conectar con Google Drive.", true);
  }
  if (!res.ok) {
    const { message, transient } = driveErrorMessage(res.status, await res.json().catch(() => null), driveShareEmail());
    throw new DriveError(message, transient);
  }
  return res;
}

/** Un número mayor que cero, o null. Drive manda la duración como texto. */
const positive = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

/** Hasta cuántos archivos de una carpeta se listan. */
export const DRIVE_FOLDER_MAX_FILES = 2_000;
const DRIVE_PAGE = 200;

/** Si el archivo es un video o una imagen que se puede publicar; null si no. PURA. */
export function driveMediaType(file: { name?: string | null; mimeType?: string | null }): DriveMediaType | null {
  const mime = (file.mimeType ?? "").toLowerCase();
  const name = file.name ?? "";
  if (mime.startsWith("video/")) return "video";
  if (IMAGE_MIME.has(mime)) return "image";
  // Drive a veces no reconoce el tipo: decide la extensión, salvo que diga que es otra cosa.
  if (mime.startsWith("application/vnd.google-apps")) return null;
  if (VIDEO_NAME.test(name)) return "video";
  return IMAGE_NAME.test(name) ? "image" : null;
}

const mediaMime = (name: string, mimeType: string | undefined, type: DriveMediaType): string => {
  if (mimeType?.startsWith(`${type}/`)) return mimeType;
  if (type === "video") return mimeType ?? "video/mp4";
  return /\.png$/i.test(name) ? "image/png" : /\.webp$/i.test(name) ? "image/webp" : "image/jpeg";
};

/**
 * La carpeta con sus videos e imágenes, por nombre (los números en orden: _2
 * antes que _10). Con `fileIds`, solo esos; los que no estén salen en `missing`.
 */
export async function readDriveFolder(folderId: string, token: string, opts?: DriveOpts & { fileIds?: readonly string[] | null }): Promise<DriveFolder> {
  const shared = "supportsAllDrives=true";
  const meta = (await (await driveGet(`${DRIVE_API}/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType&${shared}`, token, opts)).json()) as {
    id?: string;
    name?: string;
    mimeType?: string;
  };
  if (meta.mimeType !== FOLDER_MIME) throw new DriveError("El enlace no es de una carpeta de Drive. Copia el enlace de la carpeta que tiene los videos.");

  const wanted = opts?.fileIds?.length ? new Set(opts.fileIds) : null;
  const files: DriveMedia[] = [];
  const subfolders: DriveSubfolder[] = [];
  let skipped = 0;
  let pageToken = "";
  for (let page = 0; page < DRIVE_FOLDER_MAX_FILES / DRIVE_PAGE; page++) {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,videoMediaMetadata(width,height,durationMillis),imageMediaMetadata(width,height))",
      pageSize: String(DRIVE_PAGE),
      orderBy: "name",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const body = (await (await driveGet(`${DRIVE_API}/files?${params}`, token, opts)).json()) as {
      nextPageToken?: string;
      files?: {
        id?: string;
        name?: string;
        mimeType?: string;
        size?: string;
        modifiedTime?: string;
        videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string | number };
        imageMediaMetadata?: { width?: number; height?: number };
      }[];
    };
    for (const file of body.files ?? []) {
      if (wanted && (!file.id || !wanted.has(file.id))) continue;
      if (file.id && file.name && file.mimeType === FOLDER_MIME) subfolders.push({ id: file.id, name: file.name, modifiedTime: file.modifiedTime ?? null });
      const size = Number(file.size);
      const mediaType = driveMediaType(file);
      if (!file.id || !file.name || !mediaType || !Number.isFinite(size) || size <= 0) {
        skipped++;
        continue;
      }
      const media = mediaType === "video" ? file.videoMediaMetadata : file.imageMediaMetadata;
      files.push({
        id: file.id,
        name: file.name,
        mediaType,
        size,
        mimeType: mediaMime(file.name, file.mimeType, mediaType),
        width: positive(media?.width),
        height: positive(media?.height),
        durationMs: mediaType === "video" ? positive(file.videoMediaMetadata?.durationMillis) : null,
      });
    }
    pageToken = body.nextPageToken ?? "";
    if (!pageToken || (wanted && files.length + skipped >= wanted.size)) break;
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "es", { numeric: true, sensitivity: "base" });
  files.sort(byName);
  const found = new Set(files.map((f) => f.id));
  return {
    id: folderId,
    name: meta.name ?? "Carpeta",
    files,
    videos: files.filter((f) => f.mediaType === "video"),
    skipped: wanted ? 0 : skipped,
    missing: wanted ? [...wanted].filter((id) => !found.has(id)) : [],
    truncated: !wanted && Boolean(pageToken),
    subfolders: subfolders.sort(byName),
  };
}

/** Los bytes `[start, end)` de un archivo. Falla si Drive devuelve otro tramo. */
export async function downloadDriveRange(fileId: string, start: number, end: number, token: string, opts?: DriveOpts): Promise<Uint8Array> {
  if (!(end > start) || start < 0) throw new DriveError("Tramo de archivo inválido.");
  const res = await driveGet(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    token,
    opts,
    { Range: `bytes=${start}-${end - 1}` },
    60_000,
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Sin `Range` aceptado Drive manda el archivo entero (200): se recorta.
  if (res.status === 200 && bytes.length >= end) return bytes.subarray(start, end);
  if (bytes.length !== end - start) throw new DriveError("Google Drive devolvió un tramo incompleto del archivo.", true);
  return bytes;
}
