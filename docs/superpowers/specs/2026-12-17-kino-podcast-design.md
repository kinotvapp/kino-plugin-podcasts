# Kino Podcast — diseño

Fecha: 2026-12-17 · Repo: `kinotvapp/kino-plugin-podcasts` (local en `C:\dev\kino-plugin-podcasts`; todavía no existe en GitHub)
Mockup elegido: artboard «P3 · Mi cola», en la página «Podcasts» de https://claude.ai/artifact/UkxZX3mZeFyRg18WW3o3Qv
Investigación: `C:\dev\reports\Fuentes legales para plugins Kino.md` (prioridad 2, podcasts)

## Intención

Un plugin de podcasts **legal** y moderno, pensado para quien escucha todos los días. Su centro es **«Mi cola»**, la lista de
episodios que la persona arma para escuchar después, y la tarjeta **«Sigue escuchando»**.

Se descartó Zeno FM. Sus términos (zeno.fm/terms) limitan el uso a «personal use only» y prohíben el «automated use», el
«data mining» y la «retransmission of streaming content». Kino Podcast usa en cambio fuentes abiertas:

- el **directorio de iTunes** (búsqueda y top por país, sin clave);
- el **RSS de cada podcast**, que el creador publica para que cualquier app lo reproduzca.

Se reproduce siempre el audio del editor tal cual.

## Metas

1. Una pantalla propia con el diseño P3:
   - cabecera con saludo y «Tu cola de escucha»;
   - la tarjeta coral **«SIGUE ESCUCHANDO»**: el último episodio que sonó, con barra de avance y, si se sabe, cuánto falta;
   - **«A continuación»**: la cola numerada, con el tiempo total y la opción de editar (quitar, subir y bajar);
   - **«Para agregar»**: episodios nuevos de lo que sigues, con un «+» para meterlos en la cola;
   - la barra Mi cola · Nuevos · Buscar.
2. **Buscar** podcasts y ver el **Top del país**. La página de un podcast muestra sus episodios, el botón **Seguir** y en cada
   episodio ▶ y «+ a la cola».
3. **Seguir** podcasts. La pestaña **Nuevos** muestra los episodios recientes de lo que sigues; se revisan al abrir la pantalla,
   **sin avisos** en la 1.0 (decisión del usuario).
4. Escuchar en el reproductor de Kino, con el tipo `podcast`. Al terminar un episodio de la cola suena el siguiente.
5. La tarjeta **«Agrega Kino Podcast a tu pantalla de inicio»** va arriba, solo en el celular y una sola vez, como en los otros
   plugins.

## No metas (por ahora)

- Avisos en la campana y trabajo en segundo plano (`schedule`).
- Descargas para escuchar sin conexión.
- Transcripciones y capítulos.
- IA.
- Importar OPML.
- Sincronizar la cola entre aparatos (ver Restricciones).
- Un diseño aparte para el TV: el TV se adapta con valores por tamaño.

## Anti-metas

- Hacer proxy, re-emitir o cachear audio.
- Usar feeds que piden login, token o pago, y saltarse un bloqueo explícito del editor.
- Que la pantalla espere a la red sin mostrar nada.
- Bajar un RSS gigante entero en cada apertura.

## Restricciones

- **Fuentes:**
  - Búsqueda: `https://itunes.apple.com/search?media=podcast&term=…&country=<cc>&lang=es_us` y, con `entity=podcast`, el
    `feedUrl`.
  - Ficha de un podcast: `https://itunes.apple.com/lookup?id=<id>`.
  - Top por país: el feed de Apple Marketing Tools
    (`https://rss.applemarketingtools.com/api/v2/<cc>/podcasts/top/25/podcasts.json`).
  - El builder verifica las formas exactas.
  - Límite de iTunes: unas 20 peticiones por minuto por IP. Hay reportes de 403 a partir de 4 a 6 por minuto, así que se cachea
    y se pide poco.
- **RSS:**
  - Cada feed está en el servidor de su editor, así que `kino.fetch` necesita **`fetchHosts: "any"`**. Es un permiso en rojo,
    solo https y nunca la red local (GUIDE, «fetchHosts»). Un feed `http` se intenta por `https` y, si no responde, se descarta.
  - El audio (`enclosure`) puede estar en cualquier servidor, así que hace falta **`streamHosts: "any"`**, otro permiso en
    rojo.
  - **Feeds grandes:** se usa `maxBytes` de `kino.fetch` para leer solo el comienzo, donde los episodios nuevos suelen ir
    primero, unos 400 KB.
  - **Parseo del XML:** el builder verifica si `kino.html.select` lee XML. Si no, usa un parser mínimo propio de `<item>`,
    `<title>`, `<enclosure>`, `<pubDate>`, `<itunes:duration>`, `<itunes:image>` y `<guid>`, con pruebas.
- **Kino:**
  - apiVersion 35, por la pantalla inmersiva, `insets`, `caps` y la cola.
  - Sin `setTimeout`.
  - Hasta 6 fetch a la vez, 60 por llamada y 20 s por llamada.
  - `kino.storage` admite 256 KB; el `state` de la pantalla, 64 KB, y un árbol no pasa de 600 nodos.
- **Posición de escucha:** la barra de «Sigue escuchando» necesita la posición. El builder verifica qué da `playerEvent` (el
  contexto con el reproductor visible trae la posición; en modo headless no) y la guarda en `kino.storage`. Si no hay un
  dato fiable, la tarjeta se muestra sin barra ni tiempo restante.
- **Textos:** todo en es/en. Las frases de error no nombran dominios. Los commits van como kinotvapp. La firma se hace con
  la llave de Kino, después de comprobar `w/lf`.
- **Sincronización:** el modelo de Kino da `kino.shared` para resultados pequeños entre aparatos. Queda fuera de la 1.0; la
  cola y los seguidos viven en `kino.storage` del aparato.

## Enfoques considerados

- **Fuente:**
  - Zeno FM: su API JSON es cómoda, pero sus términos lo prohíben.
  - Podcast Index: su clave quedaría expuesta en el plugin.
  - **iTunes más RSS (elegido):** abierto y sin clave.
- **Cara:**
  - P1 «La revista»: claro, estilo periódico.
  - P2 «El estante»: grilla de portadas.
  - **P3 «Mi cola» (elegido por el usuario):** azul profundo `#101826`, coral `#FF8A65` y texto `#EEF2F8`.

## Diseño

### Manifiesto

- **Identidad:** `id: "kino-podcast"`, `name: "Kino Podcast"`, `version: "1.0.0"`, `apiVersion: 35`, sin `categories` en el manifiesto (ver «Respuestas de la revisión»).
- **Hosts:** `hosts: ["itunes.apple.com", "rss.marketingtools.apple.com", "rss.applemarketingtools.com", "*.mzstatic.com"]`, más `fetchHosts: "any"` y
  `streamHosts: "any"`.
- **Capacidades:** `search`, `home`, `browse`, `episodes`, `resolve`, `screen`, `queue` y `progress`.
- **Pantalla:** `{ label: "Kino Podcast", icon, menuOpens: "screen", opensFrom: ["menu","settings"], settingsButton: { label: "Abrir Kino Podcast", labelEn: "Open Kino Podcast" } }`.
- **Tema:** los colores de P3.
- **Ajustes:**
  - `country`: un select, con «auto» por defecto (como Kino Radio);
  - `autoplay`: un toggle, true por defecto, «Al terminar la cola, seguir con episodios nuevos de lo que sigues».

### Modelo

- `Show = { id (collectionId de iTunes), title, author, art, feedUrl, genre? }`.
- `Episode = { key (hash corto del guid o de la URL), showId, title, audio (la URL del enclosure), mime?, secs?, date, art? }`.
- **Refs:**
  - `pod:<showId>`: `kind: "podcast"`; `episodes()` devuelve sus episodios del RSS, el más nuevo primero.
  - `ep:<showId>:<key>`: lo resuelve `resolve`, que vuelve a leer el RSS (con caché corta) para hallar el `enclosure` por
    `key`, y devuelve `{ url, mime }`.

### La pantalla (P3)

1. **Tarjeta de pantalla de inicio** arriba (celular, una sola vez, `pin1`).
2. **Cabecera:** el saludo según la hora y «Tu cola de escucha».
3. **«SIGUE ESCUCHANDO»:**
   - Muestra el último episodio que sonó: portada, título, podcast, play y, si se sabe la posición, la barra y «te quedan N min».
   - Play continúa donde iba, porque Kino recuerda la posición de un `podcast` que reproduce; el builder lo confirma.
   - Sin historial: «Empieza tu cola» con un acceso a Buscar.
4. **«A continuación»:**
   - La cola numerada (como máximo 50 episodios) con el tiempo total.
   - Un toque en un episodio lo reproduce y deja el resto como sesión `list`.
   - «Editar» permite quitar, subir y bajar con botones.
5. **«Para agregar»:** hasta 6 episodios nuevos de lo que sigues que no estén ni en la cola ni escuchados, cada uno con «+».
6. **Pestañas:**
   - **Nuevos:** los episodios recientes de lo que sigues, agrupados por día.
   - **Buscar:** un campo de búsqueda y debajo el Top del país.
   - Una **ruta «podcast»** con la ficha: portada, autor, Seguir o Siguiendo, la descripción corta y los episodios con ▶ y «+».
7. **Barra:** Mi cola · Nuevos · Buscar. En el TV, pestañas arriba.

### Reproducir y la cola (modelo de Archive Music y Kino Radio)

- **Dos colas distintas:**
  - «Mi cola» es la lista persistente de la persona, en `kino.storage`.
  - La cola de Kino en memoria se alimenta desde ella: tocar un episodio de Mi cola guarda una sesión `list` con lo que sigue,
    y `upNext` lo entrega.
- **Al terminar un episodio:** sale de Mi cola, porque ya se escuchó. Lo detecta `trackChanged` cuando pasa al siguiente, o
  cuando la posición se acerca al final.
- **Al acabarse la cola:** con `autoplay`, sigue con episodios nuevos de lo que sigues; sin él, se detiene.
- **Regla de siempre:** una ref ajena a la sesión nunca revive una lista vieja.

### Memoria (`kino.storage`)

Las claves van versionadas:
- `pin1`: si ya se preguntó por la pantalla de inicio.
- `q1`: Mi cola, máximo 50 episodios.
- `fol1`: los seguidos, máximo 100.
- `seen1`: la fecha del último episodio visto de cada seguido.
- `hist1`: los últimos 30 escuchados, con la posición si se sabe.
- `sess1`: la sesión de la cola de Kino.
- `feed:<showId>`: la caché del feed reducida a los últimos 30 episodios, por 30 min.
- `top1`: la caché del Top del país, por 6 h.

Todas las escrituras pasan por `safeSet`, que nunca lanza. Las cachés ceden primero.

### Revisar «Nuevos» al abrir

- Se leen como máximo los 12 seguidos más recientes en una llamada (4 a la vez), y los que tienen caché fresca no se piden.
- Con más seguidos, se rota: cada apertura revisa otros 12.
- Las peticiones de iTunes se hacen solo al buscar y al abrir una ficha; nunca una por seguido.

### Carga, errores e idioma

- Esqueletos y el patrón de «ocupado».
- Un error amable con «Reintentar» que repite lo que falló.
- Un feed roto o vacío se omite sin tumbar lo demás.
- Todo en es/en.

### Pruebas

Con un iTunes falso y feeds RSS falsos:
- el parseo del RSS: Atom y RSS 2.0, la duración «hh:mm:ss» o en segundos, `enclosure` `http` o ausente, un feed truncado por
  `maxBytes`, entidades HTML y CDATA;
- la búsqueda, la ficha y el Top;
- seguir, Nuevos y «Para agregar» sin repetidos;
- Mi cola: agregar, quitar, mover, el tope y que se quite lo escuchado;
- `upNext`;
- la pantalla en celular, inmersiva y TV, sin nodos descartados y por debajo de 600 nodos y 64 KB;
- la memoria con datos dañados y con el almacenamiento lleno.

Kit: `node sdk/validate.mjs .` y `node sdk/run.mjs` contra las fuentes reales, con una búsqueda, una ficha y un `resolve`.

## Respuestas de la revisión (2026-12-17, ya verificadas)

- **Posición de escucha:**
  - `playerEvent` solo trae `positionMs` y `durationMs` con el reproductor visible (`PanelContextJson.kt`). En modo headless (pantalla
    apagada, mini player, la pantalla del plugin) no hay posición, aunque sí llegan `trackChanged` y `queueChanged`.
  - **Decisión:** se declara `progress` y se guarda con `kino.progress.set` en cada evento que traiga posición. Así sobrevive a un
    reinicio y viaja entre los aparatos de la persona.
  - La barra de «Sigue escuchando» sale **solo si hay una posición conocida**; si no, la tarjeta va sin barra ni «te quedan».
  - El mecanismo **principal** para quitar lo escuchado de Mi cola es `trackChanged` (el paso al siguiente), que llega también en
    headless. La posición cerca del final solo lo refuerza.
- **Top del país:** `rss.applemarketingtools.com` redirige (301) a `rss.marketingtools.apple.com`.
  - Se llama directo al host nuevo y se declaran los dos en `hosts`.
  - El Top no trae `feedUrl`, así que la ficha pide `lookup?id=` **solo al abrirse o al seguir**, nunca los 25 de golpe.
- **XML:** `kino.html.select` es Jsoup (HTML, no XML) y solo existe en la app, no en el kit. **Decisión:** un parser propio de
  `<item>`/`<entry>` con pruebas.
- **Feeds grandes:** `maxBytes` acepta hasta 2.000.000 y la respuesta trae `truncated`.
  - Se leen 400 KB. Si el feed viene truncado y sin ningún ítem completo, se omite ese feed.
  - Los feeds que ponen lo viejo primero son un límite conocido de la 1.0.
- **Categoría:** `categories` **no** va en el manifiesto, porque un Kino viejo lo rechazaría con un tipo nuevo. El tipo «podcasts»
  va en la entrada del catálogo al publicar.
- **Cola de Kino:**
  - Al tocar un episodio de Mi cola se guarda la sesión `list` con lo que sigue (hasta 50), y `upNext` la entrega (después, el
    autoplay).
  - Editar Mi cola mientras suena **no** toca la cola viva de Kino en la 1.0; se nota en la próxima sesión.
- **iTunes:**
  - `search` con `entity=podcast` y `lookup?id=` devuelven `collectionId`, `collectionName`, `artistName`, `feedUrl`,
    `artworkUrl600` y `primaryGenreName`.
  - Las búsquedas se cachean 6 h, sin reintentos automáticos.
  - Las portadas de los episodios en hosts no declarados se muestran igual en la pantalla (cualquier https). En los ítems de
    catálogo se usa la portada del podcast, de `*.mzstatic.com`.

## Decisiones mías (para revisar)

- **Repo e id:** el repo es `kino-plugin-podcasts`, un nombre neutro por si el nombre visible cambia, y el `id` es `kino-podcast` (nombre visible «Kino Podcast», decisión del usuario; «Mi cola» queda como el corazón de la pantalla).
- **Permisos:** dos permisos en rojo (`fetchHosts` y `streamHosts`), inevitables para leer y reproducir RSS de cualquier editor.
- **Topes:** Mi cola guarda como máximo 50 episodios y se revisan 12 seguidos por apertura, para cuidar el límite de iTunes y
  los 60 fetch por llamada.
- **Lo escuchado sale de la cola** solo; no hay que quitarlo a mano.
- **Barra de avance:** si `playerEvent` no da la posición, la tarjeta sale sin barra.
- **Sin sincronizar** la cola entre aparatos en la 1.0.

## Lo que queda al builder

- Las formas exactas de las respuestas de iTunes y Apple Marketing Tools.
- El parser de RSS.
- El icono.
- Cómo se copia el esqueleto de Kino Radio (kit, arnés, memoria, cola, pantalla, pin).
- El README.
