---
version: 1
slug: "components-repartos-dia-tsx"
primary_target: "components/repartos-dia.tsx"
related_targets: ["app/dashboard/pedidos/repartos/page.tsx","lib/repartos-dia.ts"]
---

# Repartos del día

Scope: la página `/dashboard/pedidos/repartos` («Repartos del día»): el día elegido de Lima en dos pestañas, «Salieron» (las salidas de ese día y en qué quedó cada una) y «Movimientos» (lo que se registró ese día: entregas, novedades, devoluciones y cierres sin entrega), por cobertura (Todo el Perú, Lima, Provincia, Agencia) y por courier, con la lista de salidas detrás de cada cifra. Mode: Operate.
Audience: el owner, coordinación logística y quien hace seguimiento; desde computadora, varias veces al día, y a veces desde el teléfono.
Job: saber en segundos cuánto salió y cuánto se entregó en cada cobertura, qué courier va bien o mal, y abrir las salidas con novedad o devueltas para actuar (la ficha del pedido se abre encima).
Constraints: solo lee; no inventa estados (los del MOM §17.1.2); la unidad es la salida; las cargas atrasadas de un courier se dicen, no se mezclan en silencio; sin emojis; sin desplazamiento horizontal; 44 px con puntero táctil; Solo modo claro.
Decisions (10-12-2026, Frankz): «Las dos, en pestañas» (Salieron y Movimientos) y la forma «Embudo del día» (una banda por cobertura que se abre en sus resultados, con el detalle por courier debajo).
Roll: degradado (el servicio no respondió), sin retadores; se presentaron las estructuras 6, 4 y 1 de la lista propia como «Embudo del día», «Matriz courier × resultado» y «Tablero por cobertura».

## Direction contract

THESIS: A day's delivery read as a branching funnel: each coverage's salidas split into what they became, every branch a measured bar that opens its own list; refuses the KPI-tile wall and the hero-number template.

OWN-WORLD: DESIGN.md's operations world: 28 px title with its context line, day stepper with Hoy/Ayer chips and a date field, underlined tabs, one work card per question on the slate canvas, hairline rows, tabular ink figures, outcome colors from a validated data palette (green entregadas, ink steps for not-yet results, violet novedad, amber devueltas, crit cerradas) always beside their words.

STORY: Opens the page, reads Todo el Perú (salidas, % entregadas, the stacked bar), scans Lima/Provincia/Agencia branches, clicks «Con novedad» in Lima, the list appears below with each salida's reason and courier, opens an order over the page, closes it, flips to Movimientos to see what was registered today and which part was a late load.

FIRST VIEWPORT: at 1440 × 900: title and context; the day stepper and the tabs; the funnel card with the Todo el Perú band (sentence + 16 px stacked bar + legend counts) and the three coverage branches, each a left label column (name, salidas, rate) joined by a bracket to its outcome bars; the courier card starts below the fold.

FORM: «Embudo del día», position 6 of my ordered list of grounded structures (dealt lead), seed key 27aa2990.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
