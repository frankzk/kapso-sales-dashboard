import { describe, expect, it } from "vitest";
import { DriveError, downloadDriveRange, driveErrorMessage, parseDriveFolderId, readDriveFolder } from "@/lib/google-drive";

const FOLDER = "1acffmkmEI_nIDOqdVqb6tnPJYYmvDQAC";

interface Reply {
  status?: number;
  json?: unknown;
  bytes?: Uint8Array;
}

function fakeFetch(replies: Reply[]) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  let index = 0;
  const impl = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    const reply = replies[Math.min(index++, replies.length - 1)]!;
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => reply.json ?? null,
      arrayBuffer: async () => (reply.bytes ?? new Uint8Array()).slice().buffer,
    };
  }) as unknown as typeof fetch;
  return { impl, seen };
}

describe("parseDriveFolderId", () => {
  it("saca el id del enlace que se copia de Drive", () => {
    expect(parseDriveFolderId(`https://drive.google.com/drive/folders/${FOLDER}`)).toBe(FOLDER);
    expect(parseDriveFolderId(`https://drive.google.com/drive/u/1/folders/${FOLDER}?usp=sharing`)).toBe(FOLDER);
    expect(parseDriveFolderId(`https://drive.google.com/drive/folders/${FOLDER}/`)).toBe(FOLDER);
    expect(parseDriveFolderId(`https://drive.google.com/open?id=${FOLDER}`)).toBe(FOLDER);
    expect(parseDriveFolderId(`  ${FOLDER}  `)).toBe(FOLDER);
  });

  it("no acepta enlaces de otro sitio ni texto suelto", () => {
    expect(parseDriveFolderId("")).toBeNull();
    expect(parseDriveFolderId("mis videos")).toBeNull();
    expect(parseDriveFolderId(`https://evil.example/drive/folders/${FOLDER}`)).toBeNull();
    expect(parseDriveFolderId(`https://notgoogle.com.evil.pe/drive/folders/${FOLDER}`)).toBeNull();
    expect(parseDriveFolderId("https://drive.google.com/drive/my-drive")).toBeNull();
  });
});

describe("driveErrorMessage", () => {
  it("API apagada: dice dónde activarla", () => {
    const res = driveErrorMessage(
      403,
      {
        error: {
          message:
            "Google Drive API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123 then retry.",
          errors: [{ reason: "accessNotConfigured" }],
        },
      },
      "kapta@proyecto.iam.gserviceaccount.com",
    );
    expect(res.transient).toBe(false);
    expect(res.message).toContain("no está activada");
    expect(res.message).toContain("https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123");
  });

  it("carpeta sin compartir: dice con qué correo compartirla", () => {
    const res = driveErrorMessage(404, { error: { message: "File not found: x.", errors: [{ reason: "notFound" }] } }, "kapta@proyecto.iam.gserviceaccount.com");
    expect(res.message).toContain("kapta@proyecto.iam.gserviceaccount.com");
    expect(res.message).toContain("cualquier persona con el enlace");
    expect(res.transient).toBe(false);
  });

  it("Drive ocupado: vale reintentar", () => {
    expect(driveErrorMessage(429, null, null).transient).toBe(true);
    expect(driveErrorMessage(503, null, null).transient).toBe(true);
    expect(driveErrorMessage(403, { error: { message: "Rate Limit Exceeded", errors: [{ reason: "userRateLimitExceeded" }] } }, null).transient).toBe(true);
  });

  it("otro error: repite lo que dijo Google", () => {
    expect(driveErrorMessage(400, { error: { message: "Invalid query" } }, null)).toEqual({ message: "Google Drive respondió 400: Invalid query.", transient: false });
  });
});

describe("readDriveFolder", () => {
  it("lista solo los videos, en el orden en que una persona los cuenta", async () => {
    const { impl, seen } = fakeFetch([
      { json: { id: FOLDER, name: "Videos Sebastian Mayo 2026", mimeType: "application/vnd.google-apps.folder" } },
      {
        json: {
          files: [
            { id: "f10", name: "SBD_10.mp4", mimeType: "video/mp4", size: "45000000" },
            { id: "f2", name: "SBD_2.mp4", mimeType: "video/mp4", size: "25000000" },
            { id: "doc", name: "guiones.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: "1000" },
            { id: "sub", name: "descartados", mimeType: "application/vnd.google-apps.folder", modifiedTime: "2026-12-29T10:00:00.000Z" },
            { id: "sub10", name: "Lote 10", mimeType: "application/vnd.google-apps.folder" },
            { id: "sub2", name: "Lote 2", mimeType: "application/vnd.google-apps.folder" },
            { id: "mov", name: "SBD_3.MOV", mimeType: "application/octet-stream", size: "30000000" },
            { id: "empty", name: "roto.mp4", mimeType: "video/mp4", size: "0" },
          ],
        },
      },
    ]);
    const folder = await readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl });

    expect(folder.name).toBe("Videos Sebastian Mayo 2026");
    expect(folder.videos.map((v) => [v.name, v.size])).toEqual([
      ["SBD_2.mp4", 25000000],
      ["SBD_3.MOV", 30000000],
      ["SBD_10.mp4", 45000000],
    ]);
    expect(folder.skipped).toBe(5);
    // Las subcarpetas inmediatas, también en orden.
    expect(folder.subfolders).toEqual([
      { id: "sub", name: "descartados", modifiedTime: "2026-12-29T10:00:00.000Z" }, { id: "sub2", name: "Lote 2", modifiedTime: null }, { id: "sub10", name: "Lote 10", modifiedTime: null },
    ]);
    expect(seen[0]!.headers.Authorization).toBe("Bearer GTOKEN");
    expect(decodeURIComponent(seen[1]!.url).replace(/\+/g, " ")).toContain(`'${FOLDER}' in parents and trashed = false`);
    // El token de Google va en la cabecera, nunca en la URL.
    expect(seen.map((s) => s.url).join(" ")).not.toContain("GTOKEN");
  });

  it("trae la duración y las medidas que Drive ya calculó; lo que falta queda en null", async () => {
    const { impl, seen } = fakeFetch([
      { json: { id: FOLDER, name: "Carpeta", mimeType: "application/vnd.google-apps.folder" } },
      {
        json: {
          files: [
            // Drive manda la duración como texto.
            { id: "a", name: "a.mp4", mimeType: "video/mp4", size: "10", videoMediaMetadata: { width: 1080, height: 1920, durationMillis: "42500" } },
            // Recién subido: Drive todavía no lo procesó.
            { id: "b", name: "b.mp4", mimeType: "video/mp4", size: "10" },
            { id: "c", name: "c.mp4", mimeType: "video/mp4", size: "10", videoMediaMetadata: { width: 0, height: 0, durationMillis: "" } },
          ],
        },
      },
    ]);
    const folder = await readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl });
    expect(folder.videos.map((v) => [v.name, v.width, v.height, v.durationMs])).toEqual([
      ["a.mp4", 1080, 1920, 42500],
      ["b.mp4", null, null, null],
      ["c.mp4", null, null, null],
    ]);
    expect(decodeURIComponent(seen[1]!.url)).toContain("videoMediaMetadata(width,height,durationMillis)");
  });

  it("lista videos e imágenes juntos, cada uno con su tipo", async () => {
    const { impl, seen } = fakeFetch([
      { json: { id: FOLDER, name: "Carpeta", mimeType: "application/vnd.google-apps.folder" } },
      {
        json: {
          files: [
            { id: "v", name: "3.mp4", mimeType: "video/mp4", size: "10" },
            { id: "jpg", name: "1.jpg", mimeType: "image/jpeg", size: "10", imageMediaMetadata: { width: 1080, height: 1350 } },
            { id: "png", name: "2.PNG", mimeType: "application/octet-stream", size: "10" },
            { id: "webp", name: "4.webp", mimeType: "image/webp", size: "10" },
            { id: "gif", name: "5.gif", mimeType: "image/gif", size: "10" },
            { id: "heic", name: "6.heic", mimeType: "image/heif", size: "10" },
          ],
        },
      },
    ]);
    const folder = await readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl });
    expect(folder.files.map((f) => [f.id, f.mediaType, f.mimeType])).toEqual([
      ["jpg", "image", "image/jpeg"],
      ["png", "image", "image/png"],
      ["v", "video", "video/mp4"],
      ["webp", "image", "image/webp"],
    ]);
    expect(folder.files[0]).toMatchObject({ width: 1080, height: 1350, durationMs: null });
    expect(folder.videos.map((v) => v.id)).toEqual(["v"]);
    expect(folder).toMatchObject({ skipped: 2, missing: [], truncated: false });
    expect(decodeURIComponent(seen[1]!.url)).toContain("imageMediaMetadata(width,height)");
  });

  it("con una lista de archivos trae solo esos, y dice cuáles no están", async () => {
    const { impl } = fakeFetch([
      { json: { id: FOLDER, name: "Carpeta", mimeType: "application/vnd.google-apps.folder" } },
      {
        json: {
          files: [
            { id: "a", name: "a.mp4", mimeType: "video/mp4", size: "10" },
            { id: "b", name: "b.jpg", mimeType: "image/jpeg", size: "10" },
            { id: "c", name: "c.pdf", mimeType: "application/pdf", size: "10" },
          ],
        },
      },
    ]);
    const folder = await readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl, fileIds: ["b", "c", "z"] });
    expect(folder.files.map((f) => f.id)).toEqual(["b"]);
    expect(folder.missing).toEqual(["c", "z"]);
    expect(folder.skipped).toBe(0);
  });

  it("sigue las páginas de una carpeta grande", async () => {
    const { impl, seen } = fakeFetch([
      { json: { id: FOLDER, name: "Carpeta", mimeType: "application/vnd.google-apps.folder" } },
      { json: { nextPageToken: "P2", files: [{ id: "a", name: "a.mp4", mimeType: "video/mp4", size: "10" }] } },
      { json: { files: [{ id: "b", name: "b.mp4", mimeType: "video/mp4", size: "10" }] } },
    ]);
    const folder = await readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl });
    expect(folder.videos.map((v) => v.id)).toEqual(["a", "b"]);
    expect(seen[2]!.url).toContain("pageToken=P2");
  });

  it("un enlace a un archivo no es una carpeta", async () => {
    const { impl } = fakeFetch([{ json: { id: "x", name: "video.mp4", mimeType: "video/mp4" } }]);
    await expect(readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl })).rejects.toThrow("no es de una carpeta");
  });

  it("una carpeta que la conexión no ve falla con un mensaje para la persona", async () => {
    const { impl } = fakeFetch([{ status: 404, json: { error: { message: "File not found", errors: [{ reason: "notFound" }] } } }]);
    const error = await readDriveFolder(FOLDER, "GTOKEN", { fetchImpl: impl }).catch((e) => e);
    expect(error).toBeInstanceOf(DriveError);
    expect((error as DriveError).message).toContain("Comparte la carpeta");
    expect((error as DriveError).transient).toBe(false);
  });
});

describe("downloadDriveRange", () => {
  it("pide exactamente el tramo y lo devuelve", async () => {
    const { impl, seen } = fakeFetch([{ status: 206, bytes: new Uint8Array([5, 6, 7, 8]) }]);
    const bytes = await downloadDriveRange("file1", 4, 8, "GTOKEN", { fetchImpl: impl });
    expect([...bytes]).toEqual([5, 6, 7, 8]);
    expect(seen[0]!.headers.Range).toBe("bytes=4-7");
    expect(seen[0]!.url).toContain("/files/file1?alt=media");
  });

  it("si Drive manda el archivo entero, recorta el tramo", async () => {
    const { impl } = fakeFetch([{ status: 200, bytes: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) }]);
    expect([...(await downloadDriveRange("file1", 4, 8, "GTOKEN", { fetchImpl: impl }))]).toEqual([4, 5, 6, 7]);
  });

  it("un tramo incompleto no se da por bueno: se reintenta", async () => {
    const { impl } = fakeFetch([{ status: 206, bytes: new Uint8Array([5, 6]) }]);
    const error = await downloadDriveRange("file1", 4, 8, "GTOKEN", { fetchImpl: impl }).catch((e) => e);
    expect(error).toBeInstanceOf(DriveError);
    expect((error as DriveError).transient).toBe(true);
  });

  it("no pide tramos vacíos ni al revés", async () => {
    const { impl, seen } = fakeFetch([{ status: 206, bytes: new Uint8Array() }]);
    await expect(downloadDriveRange("file1", 8, 8, "GTOKEN", { fetchImpl: impl })).rejects.toThrow("inválido");
    expect(seen).toHaveLength(0);
  });
});
