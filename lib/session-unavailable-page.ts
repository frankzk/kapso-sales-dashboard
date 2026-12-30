// Lo que responde el guardia (proxy.ts) cuando no se pudo COMPROBAR la sesión porque Auth no respondió (30-12-2026).
// Antes mandaba al ingreso, como si la persona hubiera salido. No se deja pasar a nadie: la página no trae datos y
// se vuelve a pedir sola. Es HTML suelto porque el guardia responde antes de que Next pinte nada.

export const SESSION_RETRY_SECONDS = 8;

export function sessionUnavailableHtml(): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="${SESSION_RETRY_SECONDS}">
<title>Kapta no responde</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f8fa;color:#545969;font:14px/1.5 system-ui,sans-serif}
main{max-width:24rem;padding:24px;text-align:center}
h1{margin:0 0 8px;font-size:18px;color:#1a1b25}
p{margin:0}
</style>
</head>
<body>
<main role="status">
<h1>No pudimos comprobar tu sesión</h1>
<p>La base de datos no respondió. Tu sesión sigue abierta: esta página se vuelve a cargar sola en ${SESSION_RETRY_SECONDS} segundos.</p>
</main>
</body>
</html>`;
}
