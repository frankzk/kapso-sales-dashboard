# Instrucciones del repositorio

## Master Operations Map (MOM)

La fuente de verdad funcional del Master de Pedidos es
`docs/mom/master-pedidos-v1.md`.

Antes de modificar estados, macroetapas, preparación, rutas, devoluciones,
liquidaciones, pagos, permisos o cierres:

1. Lee la sección aplicable del MOM.
2. Conserva la identidad independiente de pedido y salida física.
3. Registra hechos nuevos; no sobrescribas ni elimines historial operativo.
4. Mantén la tienda como única fuente de pedidos (Shopify hasta su cierre,
   WooCommerce después: MOM §2 y §38) y Kapta como fuente operativa.
5. Actualiza el MOM en el mismo cambio si la implementación modifica una regla.
6. Añade o actualiza pruebas del resolver, permisos o transición afectada.

Miro es la fuente visual. Si una captura y la especificación escrita difieren,
detén el cambio de regla y documenta la decisión aprobada en el MOM primero.

## Ramas y despliegue

**Producción sale de `main`.** Vercel despliega esa rama, que **no** es la que la
API de GitHub devuelve como `default_branch`: esa es la rama de integración
(hoy `claude/youthful-babbage-atjexn`), y de ella solo salen previews. Leer el
`default_branch` y darlo por destino es lo que dejó la #519 mergeada, en verde y
sin llegar a producción. Si dudas, mira de dónde salen los despliegues con
`target: "production"`, no cómo se llama la rama.

El orden es este y no otro:

1. Rama de trabajo → PR contra la **rama de integración**.
2. Se mergea el PR ahí.
3. `main` avanza **solo por fast-forward** desde la rama de integración.
4. Vercel despliega producción al recibir `main`.

**Las ramas `claude/*`, `codex/*` y `agent/*` no construyen vista previa en
Vercel** (`git.deploymentEnabled` en `vercel.json`, 15-12-2026): cada push
costaba un build y nadie abría esas vistas. El PR lo compila y lo prueba GitHub
(`.github/workflows/ci.yml`: tipos, pruebas y build). Si un cambio necesita una
vista previa, súbelo en una rama con otro prefijo (por ejemplo `preview/…`).

**Nada entra a `main` por otra vía.** El 29-08-2026 la #517 se mergeó
directamente en `main` mientras la #521 iba por la rama de integración: las dos
ramas divergieron y hubo que unirlas con un commit de merge. Tocaban ficheros
distintos y costó eso; sobre los mismos habría costado un conflicto que resolver
a ciegas, sin el autor de ninguno de los dos cambios delante.

**Desplegar no aplica migraciones.** Cada migración se corre a mano **antes** de
que salga el código que la necesita; el porqué y el comando están en
`DEPLOY.md`.

## Skills y base de producción

En `.claude/skills/` hay tres skills (`README.md` dice de dónde sale cada una):

- **`diagnostico-kapta`**: úsala cuando Kapta va lento, se cae, la base se reinicia o a alguien «se le quitan los
  permisos».
- **`supabase`** y **`supabase-postgres-best-practices`**: las oficiales de Supabase, sin cambios.

Donde las de Supabase digan otra cosa, **manda este repositorio**:

- La base de producción es de **solo lectura** sin un sí de la persona para ese cambio.
- El esquema nunca se cambia con `execute_sql`, `supabase db push` ni `supabase db pull`: cada cambio es una migración
  numerada en `db/migrations/`, con `node scripts/gen-apply.mjs` después, y se corre a mano antes del código.
- Las migraciones se prueban en un Postgres desechable (`scripts/verify-db.sh`), no en producción.
- No se crean `config.toml`, `supabase/migrations/` ni `supabase/schemas/`.
