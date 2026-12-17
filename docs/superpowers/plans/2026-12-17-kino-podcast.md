# Kino Podcast — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> En este usuario, Kino se ejecuta con el skill `orquestar`: el líder reparte, el `Implementador` escribe y el líder revisa.

**Goal:** construir Kino Podcast 1.0.0 con podcasts del directorio de iTunes y el RSS de cada podcast, la pantalla P3 «Mi cola»,
seguir podcasts y una cola persistente.

**Architecture:** un solo `plugin.js` sin build, con secciones numeradas, igual que Kino Radio (`C:\dev\kino-plugin-radio`), de
donde se copian el kit (`sdk/`, `kino.d.ts`, `contract.json`), el arnés de pruebas y los patrones de memoria, cola, pantalla y
tarjeta de inicio. Las secciones son:

0. almacenamiento
1. clientes (iTunes y Top de Apple)
2. textos
3. RSS (lectura y parser)
4. modelos (Show y Episode)
5. catálogo
6. memoria
7. cola y progreso
8. pantalla

**Tech Stack:** el JavaScript del motor de Kino (sin APIs de Node ni `setTimeout`) y el kit `sdk/` de apiVersion 39. Las
pruebas corren con `node --test test/*.test.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-17-kino-podcast-design.md`. Lee también su sección «Respuestas de la revisión». El
mockup es el artboard «P3 · Mi cola». Su HTML local está en `C:\Users\User\Documents\kino-canvas\project\PodCola.dc.html`.

## Global Constraints

- **Manifiesto:**
  - `id: "kino-podcast"`, `name: "Kino Podcast"`, `version: "1.0.0"`, `apiVersion: 35`.
  - **Sin** `categories`.
  - `hosts: ["itunes.apple.com", "rss.marketingtools.apple.com", "rss.applemarketingtools.com", "*.mzstatic.com"]`.
  - `fetchHosts: "any"` y `streamHosts: "any"`.
  - `capabilities: ["search","home","browse","episodes","resolve","screen","queue","progress"]`.
  - `screen: { label: "Kino Podcast", icon: <de la tabla de ui.md>, menuOpens: "screen", opensFrom: ["menu","settings"], settingsButton: { label: "Abrir Kino Podcast", labelEn: "Open Kino Podcast" } }`.
  - `theme`: `background` `#101826`, `surface` `#1A2436`, `accent` `#FF8A65`, `onAccent` `#2B0E05`, `highlight` `#EEF2F8`.
  - Ajustes:
    - `country`: un `select`, `auto` por defecto y los mismos países que Kino Radio.
    - `autoplay`: un `toggle` con default true. Label «Seguir con episodios nuevos» / "Keep playing new episodes"; el hint dice
      «Al terminar la cola, seguir con episodios nuevos de lo que sigues».
    - Una sección `about`, con su `labelEn` y su `hintEn`.
- **iTunes:**
  - `search?media=podcast&entity=podcast&term=…&country=<cc>` y `lookup?id=<id>`.
  - El Top va directo a `https://rss.marketingtools.apple.com/api/v2/<cc>/podcasts/top/25/podcasts.json`. No trae `feedUrl`:
    el `lookup` se hace solo al abrir la ficha o al seguir.
  - Las búsquedas y los `lookup` se cachean 6 h y el Top también 6 h. Sin reintentos automáticos contra iTunes.
- **RSS:**
  - Se pide con `kino.fetch(url, { maxBytes: 400000, timeoutMs: 8000 })`, siempre `https`: un feed `http` se intenta por `https`
    y, si no responde, se omite.
  - Se lee con un parser propio (RSS 2.0 y Atom).
  - Cada feed se cachea reducido a 30 episodios en `feed:<showId>` por 30 min.
  - Si viene truncado y sin ningún ítem completo, ese feed se omite.
- **Refs:**
  - `pod:<showId>` es un ítem con `kind: "podcast"`. `episodes()` devuelve sus episodios, el más nuevo primero.
  - `ep:<showId>:<key>`: `key` es un hash corto y estable del `guid`, o de la URL del audio si no hay `guid`, con caracteres
    `[A-Za-z0-9_-]`. `resolve` devuelve `{ url, mime }`.
- **Memoria** (todo pasa por `safeSet`, que nunca lanza, y las cachés ceden primero):
  - `pin1`: si ya se preguntó por la pantalla de inicio.
  - `q1`: Mi cola, máximo 50 episodios.
  - `fol1`: los seguidos, máximo 100.
  - `seen1`: el último episodio visto de cada seguido.
  - `hist1`: los últimos 30 escuchados.
  - `sess1`: la sesión de la cola de Kino.
  - `feed:<id>`, `top1:<cc>`, `it1:<hash>`: cachés.
- **Progreso:**
  - `kino.progress.set({ id: <key estable del episodio>, fraction, title, label, resume: { ref } })` en cada `playerEvent` que
    traiga `positionMs` y `durationMs`.
  - Lo escuchado sale de Mi cola por `trackChanged` (el paso al siguiente), o cuando `fraction` es 0.95 o más.
  - Sin una posición conocida, la tarjeta sale sin barra.
- **Al abrir la pantalla** se revisan como máximo 12 seguidos (4 a la vez), rotando, y se saltan los que tienen caché fresca.
- **Kino:**
  - Sin `setTimeout`.
  - Hasta 6 fetch a la vez, 60 por llamada y 20 s por llamada.
  - El `state` no pasa de 64 KB y un árbol no pasa de 600 nodos.
  - Las escrituras de cola y el play solo ocurren dentro de un toque.
  - El `id` de `go.play` sigue el patrón `[A-Za-z0-9._~-]`.
  - El `arg` de un ListTile es un string.
  - Los colores son roles.
  - Para redibujar hace falta un parche de `state`.
  - Todo texto va en es/en, y las frases de error no nombran dominios.
- **Tarjeta de inicio:** «Agrega Kino Podcast a tu pantalla de inicio» va **arriba**, solo en el celular y una vez, con el patrón
  de Kino Radio.
- **Commits:** como kinotvapp en la `main` local, con staging explícito, sin `Co-Authored-By` y sin push. `.gitattributes`
  (`* text=auto eol=lf`) ya existe; antes de cada commit hay que comprobar `git ls-files --eol`.

## Review Focus

1. **Un feed raro:** sin `enclosure`, con duración en `hh:mm:ss`, en segundos o vacía, con CDATA, entidades, Atom, truncado o
   en `http`. Se espera que se omita lo inservible sin romper el resto. La prueba va en la Task 3.
2. **iTunes responde 403 o se demora:** se espera la caché vieja o «Reintentar», nunca una pantalla vacía. La prueba va en la
   Task 2.
3. **Muchos seguidos (100) al abrir:** se espera que no se pase de 60 fetch ni de 20 s, que se revisen 12 rotando y que nada se
   repita. La prueba va en la Task 6.
4. **Mi cola llena o editada mientras suena:** se espera que se respete el tope de 50, que nada falle y que una ref ajena nunca
   reviva una lista vieja. La prueba va en la Task 6.
5. **La pantalla con datos peores que el caso típico:** títulos de 200 caracteres, 50 en la cola y 100 seguidos. Se espera
   quedar bajo 64 KB y 600 nodos, con la barra de abajo visible. La prueba va en la Task 7.

---

### Task 1: esqueleto

**Files:**
- Create: `kino-plugin.json`, `plugin.js` (mínimo), `.gitignore`, `LICENSE` (MIT, kinotvapp), `test/harness.mjs`,
  `test/manifest.test.mjs`.
- Copy from `C:\dev\kino-plugin-radio`: `sdk/`, `kino.d.ts`, `contract.json`.

**Interfaces:**
- Produces:
  - el manifiesto de Global Constraints;
  - en `test/harness.mjs`, `fakePod({ search, lookup, top, feeds: { url: xml | Response }, fail })` y
    `plugin({ config, lang, fetchImpl, queueRevoked?, now? })`, con la misma forma que Kino Radio. Registra las URL, las cabeceras
    y las opciones (`maxBytes`, `timeoutMs`).

- [ ] **Step 1:** escribir la prueba del manifiesto.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** el manifiesto y un `plugin.js` mínimo que acepte el validador.
- [ ] **Step 4:** PASS, y `node sdk/validate.mjs .` acepta el plugin.
- [ ] **Step 5:** commit `feat: esqueleto de Kino Podcast`.

### Task 2: clientes de iTunes y del Top

**Files:**
- Modify: `plugin.js` (secciones 0-2)
- Test: `test/itunes.test.mjs`

**Interfaces:**
- Produces:
  - `Show = { id, title, author, art, feedUrl?, genre? }`;
  - `searchShows(text, { cc }) → Show[]`;
  - `lookupShow(id) → Show | null`;
  - `topShows(cc) → Show[]` (sin `feedUrl`);
  - `countryOf(config, lang)`;
  - `safeSet` y `readJson`;
  - `TEXTS` y `t()`.

- [ ] **Step 1: pruebas.**
  - Las formas de búsqueda, `lookup` y Top, con datos de ejemplo reales.
  - El Top usa el host nuevo.
  - Hay caché de 6 h y la búsqueda no se repite dentro de ese tiempo.
  - Con un 403 se usa la caché vieja; sin caché, se lanza `unavailable` con una frase que no nombra dominios (Review Focus 2).
  - `countryOf`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: búsqueda y Top de podcasts`.

### Task 3: RSS

**Files:**
- Modify: `plugin.js` (secciones 3-4)
- Test: `test/rss.test.mjs`, más XML de ejemplo en `test/feeds/`.

**Interfaces:**
- Produces:
  - `Episode = { key, showId, title, audio, mime?, secs?, date, art? }`;
  - `parseFeed(xml, showId) → { title?, art?, episodes: Episode[] }`;
  - `feedOf(show) → Episode[]`: usa la caché `feed:` y `maxBytes`;
  - `keyOf(guidOrUrl)`: un hash corto y estable.

- [ ] **Step 1: pruebas** (Review Focus 1).
  - RSS 2.0 y Atom.
  - CDATA y entidades.
  - Duración en `hh:mm:ss`, `mm:ss`, segundos o vacía.
  - Un ítem sin `enclosure` se omite.
  - Un `enclosure` http se pasa a https.
  - Un feed truncado conserva los ítems completos.
  - `keyOf` es estable.
  - La caché dura 30 min.
  - Un feed roto da `[]` sin lanzar.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: lector de RSS de podcasts`.

### Task 4: catálogo

**Files:**
- Modify: `plugin.js` (sección 5)
- Test: `test/catalog.test.mjs`

**Interfaces:**
- Produces:
  - `itemOf(show)`: `kind: "podcast"`, `ref: "pod:<id>"`, `poster: art`.
  - `search`: los podcasts del país y, si no hay nada, de todo el mundo.
  - `home`: las filas «Mi cola» (si tiene algo) y «Top en <país>».
  - `browse`: refs `top:<cc>` y `q:<texto>`.
  - `episodes("pod:<id>")`: usa `lookup` si falta `feedUrl`, luego `feedOf`, y devuelve los episodios con `ref: "ep:<id>:<key>"`
    y la portada del podcast.
  - `resolve("ep:<id>:<key>")`: devuelve `{ url, mime }` y da `not_found` si no lo encuentra.

- [ ] **Step 1: pruebas** con `checked()` del kit, sin descartes, para `search`, `home`, `browse`, `episodes` y `resolve`.
  Incluye el `mime` desde el `enclosure` (`audio/mpeg`, `audio/x-m4a`, `audio/aac`).
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: catálogo de podcasts`.

### Task 5: memoria, cola y progreso

**Files:**
- Modify: `plugin.js` (secciones 6-7, portadas de Kino Radio y adaptadas)
- Test: `test/memory.test.mjs`, `test/queue.test.mjs`

**Interfaces:**
- Produces:
  - Mi cola: `queueList()`, `queueAdd(ep)`, `queueRemove(key)`, `queueMove(key, delta)` (sube o baja de a uno),
    `queueTotalSecs()` y `queueHas(key)`.
  - Seguidos: `follow(show)`, `unfollow(id)`, `following()`, `markSeen(id, date)`, `newEpisodes()` (lo nuevo según `seen1`).
  - Historial: `recordPlayed(ep, pos?)` y `historyList()`.
  - Sesión: `startSession` y `readSession`.
  - Tarjeta de inicio: `pinAsked()` y `setPinAsked()`.
  - Cola de Kino:
    - `upNext({ current })` entrega el resto de la sesión `list` y, después, con `autoplay`, episodios nuevos de lo que sigues
      que no estén escuchados ni en la cola.
  - `playerEvent`:
    - con `trackChanged`, registra el episodio y saca el anterior de Mi cola;
    - si el evento trae posición, llama a `kino.progress.set` y quita el episodio de Mi cola cuando `fraction` es 0.95 o más.

- [ ] **Step 1: pruebas.**
  - Datos dañados y almacenamiento lleno: la caché cede.
  - Topes: 50 en la cola, 100 seguidos y 30 en el historial.
  - Mover en los bordes de la lista.
  - `newEpisodes` sin repetidos.
  - `upNext` con la lista, con nuevos, con `autoplay` apagado, con una ref ajena y con `queueRevoked`.
  - `trackChanged` saca de la cola.
  - `progress.set` solo cuando hay posición (con el falso del kit, si `kino.progress` existe ahí; si no, un espía).
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** commit `feat: Mi cola, seguidos, historial y progreso`.

### Task 6: pantalla P3, la pestaña «Mi cola»

**Files:**
- Modify: `plugin.js` (sección 8)
- Test: `test/screen.test.mjs`, con el setup de Kino Radio.

**Interfaces:**
- Consumes: las Tasks 2 a 5. La maquinaria de pantalla (inmersiva o barra fusionada, espacio superior según `insets`,
  `busy`/`LOADED`, tarjeta de inicio, `retryCard` que repite lo que falló, avatar con iniciales) se copia de la sección 8 de
  Kino Radio.
- Produces: `screen` y `screenEvent`.
  - El estado es `{ tab: "queue"|"new"|"search", route?, show?, home?, results?, top?, error? }`.
  - La pestaña Mi cola muestra, en este orden:
    - la tarjeta de inicio;
    - la cabecera (saludo según la hora y «Tu cola de escucha»);
    - «Sigue escuchando» (`historyList()[0]` más `kino.progress.get`);
    - «A continuación» (cola numerada, tiempo total, «Editar» que muestra subir, bajar y quitar);
    - «Para agregar» (hasta 6 de `newEpisodes()` que no estén en la cola, con «+»);
    - la barra Mi cola · Nuevos · Buscar.
  - Eventos:

    | Evento | Qué hace |
    | --- | --- |
    | `open` | Revisa los seguidos según Global Constraints, sin pedir nada a iTunes |
    | `playQ` (arg `"<i>"`) | Sesión `list` desde i, y `go.play` |
    | `resume` | Reproduce lo último |
    | `edit` | Activa el modo edición |
    | `up` / `down` / `rm` (arg key) | Cambia la cola, con un parche de `state` |
    | `add` (arg key) | Agrega a la cola, con un parche de `state` |
    | `pinYes` / `pinNo` | La tarjeta de inicio |
    | `tab` | Cambia de pestaña |
    | `retry` | Repite lo que falló |

- [ ] **Step 1: pruebas** (todas sin descartes):
  - esqueletos antes de los datos;
  - la tarjeta de inicio va primero, solo en el celular y una vez;
  - «Sigue escuchando» con y sin progreso;
  - editar la cola;
  - `playQ` guarda la sesión y responde `go.play` con `kind: "podcast"` (o el que el contrato exija para un episodio; verificar
    en GUIDE);
  - `open` con 100 seguidos no pasa de 60 fetch, revisa 12 y no pide nada a iTunes (Review Focus 3);
  - la cola llena con títulos largos queda bajo 64 KB y 600 nodos (Review Focus 5);
  - todo en es/en.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS, más `node sdk/run.mjs . screen` en celular y en inmersivo, sin nodos descartados.
- [ ] **Step 5:** commit `feat: pantalla Mi cola`.

### Task 7: Nuevos, Buscar, ficha del podcast y TV

**Files:**
- Modify: `plugin.js` (sección 8)
- Test: `test/screen.test.mjs`

**Interfaces:**
- Consumes: la Task 6.
- Produces:
  - **Nuevos:** episodios de lo que sigues agrupados por día, con ▶ y «+».
  - **Buscar:** un campo más el Top del país en una grilla de portadas, y la búsqueda con respaldo mundial.
  - **Ruta `podcast`:** portada, autor, Seguir o Siguiendo (`follow`/`unfollow`, con parche de `state`), y episodios con ▶ y
    «+». El `lookup` solo se hace aquí o al seguir.
  - **TV:** pestañas arriba, `titleCard` con `focusData` si hay `focusDetails`, nada en la esquina de cerrar y nunca la tarjeta
    de inicio.
  - Las listas dibujadas se cortan para quedar bajo 600 nodos, como en Kino Radio.

- [ ] **Step 1: pruebas.**
  - Cada pestaña y la ruta, en celular, tableta y TV, sin descartes.
  - Seguir y dejar de seguir redibujan.
  - El Top sin `feedUrl` hace el `lookup` al abrir la ficha.
  - Buscar sin resultados en el país busca en todo el mundo.
  - Con 100 seguidos y títulos largos queda bajo 600 nodos y 64 KB (Review Focus 5).
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS, más `node sdk/run.mjs --context '{"device":"tv"}' . screen` sin descartes.
- [ ] **Step 5:** commit `feat: Nuevos, Buscar, ficha y TV`.

### Task 8: cierre

**Files:**
- Create: `README.md` (en inglés, con el estilo de Kino Radio), `icon.png` (512 px, generado con un script de `test/` como el de
  Kino Radio: un icono de podcast o micrófono coral `#FF8A65` sobre `#101826`) y el script del icono.
- Modify: `kino-plugin.json` (solo el campo `icon`).

- [ ] **Step 1:** el README cubre:
  - las fuentes (iTunes y RSS) y por qué no Zeno;
  - que se reproduce el audio del editor tal cual;
  - los dos permisos en rojo;
  - las pantallas;
  - Mi cola, los seguidos y el progreso, con su límite (solo con el reproductor visible);
  - los ajustes;
  - el almacenamiento;
  - lo que no hace;
  - cómo desarrollarlo.
- [ ] **Step 2:** todas las pruebas PASS y el validador lo acepta.
- [ ] **Step 3:** prueba en vivo: buscar «radio ambulante», abrir la ficha, ver los episodios y hacer `resolve` de uno; el Top de
  CO. El resumen va al reporte.
- [ ] **Step 4:** commit `docs: README e icono de Kino Podcast 1.0.0`. Crear el repo, firmar y publicar no forman parte de este
  plan.
