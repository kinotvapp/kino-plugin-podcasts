// @ts-check
/// <reference path="./kino.d.ts" />
// Kino plugin: Kino Podcast -- podcasts from the open Apple Podcasts directory and their RSS feeds (apiVersion 35).
// Read it top to bottom:
//   0. storage (safeSet)   1. iTunes client (search, lookup, top; cached)   2. texts   3. RSS reader (RSS 2.0 and Atom)
//   4. catalog (search, home, browse, episodes, resolve)   5. follows (fol1, seen1)   6. memory (queue, history, progress)
//   7. queue (upNext)   8. screen
// Declared hosts: itunes.apple.com, rss.marketingtools.apple.com, rss.applemarketingtools.com and *.mzstatic.com; feeds go
// through fetchHosts "any". Skeleton: every export answers empty until its task fills it in.

const VERSION = "1.0.4"; // the manifest's version, sent in the User-Agent
const TIMEOUT_MS = 8000;
const SIX_HOURS = 6 * 3600 * 1000;
const ITUNES = "https://itunes.apple.com/";

// ---- 0. storage (safeSet) -------------------------------------------------------------------------------------

// The caches give way first when storage is full; the queue, follows, history and the session never do. Each cache family
// is capped, and the oldest entry (by its `at`) is the first to go.
const CACHE_CAPS = { "it1:": 8, "lk1:": 40, "top1:": 3, "feed:": 20 };
const CACHE_RE = /^(feed:|top1:|it1:|lk1:)/;

// Cache keys of a family (or all), oldest first; an unreadable entry counts as the oldest.
function cacheKeys(prefix) {
  try {
    const keys = kino.storage
      .keys()
      .filter((k) => (prefix ? k.startsWith(prefix) : CACHE_RE.test(k)))
      .map((k) => [k, (readJson(k) || {}).at || 0])
      .sort((x, y) => x[1] - y[1])
      .map(([k]) => k);
    // Followed shows' feeds go last, so browsing never evicts them before the others.
    const mine = new Set(following().map((s) => "feed:" + s.id));
    return [...keys.filter((k) => !mine.has(k)), ...keys.filter((k) => mine.has(k))];
  } catch {
    return [];
  }
}

// Writes a cache entry { at, data } and drops the oldest ones of its family beyond the cap.
function putCache(key, data) {
  const prefix = Object.keys(CACHE_CAPS).find((p) => key.startsWith(p));
  const old = prefix ? cacheKeys(prefix).filter((k) => k !== key) : [];
  for (const k of old.slice(0, Math.max(0, old.length - CACHE_CAPS[prefix] + 1))) {
    try {
      kino.storage.remove(k);
    } catch {
      /* it stays */
    }
  }
  return safeSet(key, JSON.stringify({ at: Date.now(), data }));
}

// A write that never throws: a full or refused storage must not break a call that already has its answer.
function safeSet(key, value, opts) {
  const victims = [];
  for (let i = 0; i <= 64; i++) {
    try {
      if (opts && opts.ttlMs) kino.storage.set(key, value, { ttlMs: opts.ttlMs });
      else kino.storage.set(key, value);
      return true;
    } catch (e) {
      if (!(e && e.code === "too_large")) return false;
      if (!victims.length) victims.push(...cacheKeys().filter((k) => k !== key));
      const victim = victims.shift();
      if (!victim) return false;
      try {
        kino.storage.remove(victim);
      } catch {
        return false;
      }
    }
  }
  return false;
}

function readJson(key) {
  try {
    const v = kino.storage.get(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

// ---- 1. iTunes client (search, lookup, top; cached) -----------------------------------------------------------

// The cache keeps { at, data } with no TTL of its own, so a stale copy stays readable when iTunes is down.
async function cached(key, url, reduce) {
  const raw = readJson(key);
  const hit = raw && Array.isArray(raw.data) ? raw : null; // an older raw entry is not a copy
  if (hit && Date.now() - hit.at < SIX_HOURS) return hit.data;
  try {
    const r = await kino.fetch(url, { headers: { "User-Agent": "KinoPodcast/" + VERSION }, timeoutMs: TIMEOUT_MS });
    if (r.ok) {
      const data = reduce(await r.json()); // only the reduced shows are kept, never iTunes' raw JSON
      putCache(key, data);
      return data;
    }
  } catch {
    /* the stale copy below */
  }
  if (hit) return hit.data;
  throw kino.error("unavailable", "the directory did not answer", { userMessage: t("unavailable") });
}

function hashOf(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const https = (u) => String(u || "").trim().replace(/^http:\/\//i, "https://");

// A raw iTunes result or Top entry as a Show, or null without an id or a title.
function showOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.collectionId || raw.id || "").trim();
  const title = String(raw.collectionName || raw.name || "").trim();
  if (!id || !title) return null;
  const art = String(raw.artworkUrl600 || "").trim() || String(raw.artworkUrl100 || "").replace("100x100", "600x600");
  const show = { id, title, author: String(raw.artistName || "").trim(), art };
  const feed = https(raw.feedUrl);
  if (feed.startsWith("https://")) show.feedUrl = feed;
  const genre = String(raw.primaryGenreName || (raw.genres && raw.genres[0] && raw.genres[0].name) || "").trim();
  if (genre) show.genre = genre;
  return show;
}

const showsOf = (list) => (Array.isArray(list) ? list : []).map(showOf).filter(Boolean);

async function searchShows(text, { cc } = {}) {
  const term = String(text || "").trim().slice(0, 100);
  if (!term) return [];
  const country = cc === "" ? "" : String(cc || "US").toUpperCase(); // cc "" searches the whole directory
  const url = ITUNES + "search?media=podcast&entity=podcast&term=" + encodeURIComponent(term) + (country ? "&country=" + encodeURIComponent(country) : "");
  const key = "it1:" + hashOf(term.toLowerCase() + "|" + country) + term.length;
  return cached(key, url, (j) => showsOf(j.results));
}

async function lookupShow(id) {
  const key = String(id || "").trim();
  if (!/^\d+$/.test(key)) return null;
  return (await cached("lk1:" + key, ITUNES + "lookup?id=" + key, (j) => showsOf(j.results).slice(0, 1)))[0] || null;
}

async function topShows(cc) {
  const country = String(cc || "US").toUpperCase();
  const url = "https://rss.marketingtools.apple.com/api/v2/" + country.toLowerCase() + "/podcasts/top/25/podcasts.json";
  return cached("top1:" + country, url, (j) => showsOf((j.feed || {}).results).map(({ feedUrl: _drop, ...rest }) => rest));
}

// ---- 2. texts -------------------------------------------------------------------------------------------------

// Every text the person reads, in Spanish and English. An error's sentence names no domain. kino.lang is the person's
// language ("es-CO"); anything that is not Spanish reads English.
const TEXTS = {
  es: {
    unavailable: "No pudimos cargar los podcasts ahora. Intenta de nuevo en un momento.",
    rowQueue: "Mi cola",
    rowTop: "Top en {country}",
    noEpisodes: "Este podcast no tiene episodios disponibles ahora.",
    noAudio: "No encontramos el audio de este episodio.",
    episode: "Episodio {n}",
  },
  en: {
    unavailable: "We couldn't load the podcasts right now. Try again in a moment.",
    rowQueue: "My queue",
    rowTop: "Top in {country}",
    noEpisodes: "This podcast has no episodes available right now.",
    noAudio: "We couldn't find this episode's audio.",
    episode: "Episode {n}",
  },
};

function t(key, vars) {
  const lang = String(kino.lang || "").toLowerCase().startsWith("es") ? "es" : "en";
  const template = TEXTS[lang][key] || TEXTS.es[key] || key;
  return vars ? template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k])) : template;
}

// The country for the directory: the setting, else the one picked in the screen's menu that the setting cannot hold, else the
// region of the app's language, else US.
const PICKED_CC = "cc1";
function pickedCountry() {
  try {
    const v = String(kino.storage.get(PICKED_CC) || "");
    return COUNTRY_CODES.includes(v) ? v : "";
  } catch (_) {
    return "";
  }
}
function countryOf(config, lang) {
  const set = String(config && config.get ? config.get("country") || "auto" : "auto");
  if (set !== "auto") return set.toUpperCase();
  const picked = pickedCountry();
  if (picked) return picked;
  const m = /^[a-z]{2,3}[-_]([a-z]{2})\b/i.exec(String(lang || ""));
  return m ? m[1].toUpperCase() : "US";
}

// ---- 3. RSS reader (RSS 2.0 and Atom) -------------------------------------------------------------------------

// shortcut: regex over the text, not a real XML parser; it reads the shapes podcast hosts publish, and a feed it cannot read
// gives no episodes. Upgrade only if a real feed needs more.
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (m, d, h, n) => {
    if (n) return ENTITIES[n.toLowerCase()];
    const code = d ? parseInt(d, 10) : parseInt(h, 16);
    try {
      return String.fromCodePoint(code);
    } catch {
      return m;
    }
  });
}

// Text with CDATA sections kept as they are and the rest entity-decoded.
function textOf(raw) {
  return raw
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) => (part.startsWith("<![CDATA[") ? part.slice(9, -3) : decodeEntities(part)))
    .join("")
    .trim();
}

const esc = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The text of the first <name>...</name> (a qualified name such as itunes:duration is matched whole), or "".
function tagText(block, name) {
  const m = new RegExp("<" + esc(name) + "(?=[\\s>/])[^>]*?(?:/>|>([\\s\\S]*?)</" + esc(name) + "\\s*>)", "i").exec(block);
  return m && m[1] ? textOf(m[1]) : "";
}

// The attributes of every <name .../> or <name ...> tag, as objects.
function tagAttrs(block, name) {
  const out = [];
  const re = new RegExp("<" + esc(name) + "(?=[\\s/>])([^>]*)>", "gi");
  for (let m = re.exec(block); m; m = re.exec(block)) {
    const attrs = {};
    for (const a of m[1].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].toLowerCase()] = decodeEntities(a[2] !== undefined ? a[2] : a[3]).trim();
    out.push(attrs);
  }
  return out;
}

function secsOf(text) {
  const s = String(text || "").trim();
  if (!/^\d+(?::\d+){0,2}(?:\.\d+)?$/.test(s)) return undefined;
  const secs = s.split(":").reduce((acc, p) => acc * 60 + parseFloat(p), 0);
  return secs > 0 ? Math.round(secs) : undefined;
}

// Complete <tag>...</tag> blocks only: a cut one (truncated feed) has no closing tag and is not matched.
function blocksOf(xml, tag) {
  return [...xml.matchAll(new RegExp("<" + tag + "(?=[\\s>])[^>]*>([\\s\\S]*?)</" + tag + "\\s*>", "gi"))].map((m) => m[1]);
}

function episodeOf(block, showId) {
  let enc = tagAttrs(block, "enclosure").find((a) => a.url);
  if (!enc) {
    const link = tagAttrs(block, "link").find((a) => (a.rel || "").toLowerCase() === "enclosure" && a.href);
    if (link) enc = { url: link.href, type: link.type };
  }
  const audio = enc ? https(enc.url) : "";
  if (!audio.startsWith("https://")) return null;
  const ep = {
    key: keyOf(tagText(block, "guid") || tagText(block, "id") || enc.url),
    showId: String(showId),
    title: tagText(block, "title") || "-",
    audio,
    date: 0,
  };
  const mime = String(enc.type || "").trim();
  if (mime) ep.mime = mime;
  const secs = secsOf(tagText(block, "itunes:duration"));
  if (secs) ep.secs = secs;
  const when = Date.parse(tagText(block, "pubDate") || tagText(block, "published") || tagText(block, "updated") || tagText(block, "dc:date"));
  if (Number.isFinite(when)) ep.date = when;
  const art = https((tagAttrs(block, "itunes:image")[0] || {}).href);
  if (art.startsWith("https://")) ep.art = art;
  // The publisher's own numbers (Kino's limits: episode 1-99999, season 1-999); without them episodes() derives stable ones.
  const num = parseInt(tagText(block, "itunes:episode"), 10);
  if (num >= 1 && num <= 99999) {
    ep.number = num;
    const season = parseInt(tagText(block, "itunes:season"), 10);
    if (season >= 1 && season <= 999) ep.season = season;
  }
  return ep;
}

// An xml text as { title?, art?, episodes }, never throwing: a feed it cannot read has no episodes.
function parseFeed(xml, showId) {
  try {
    const text = String(xml || "");
    const rss = blocksOf(text, "item");
    const items = rss.length ? rss : blocksOf(text, "entry");
    const first = text.search(/<(?:item|entry)(?=[\s>])/i);
    const head = (first < 0 ? text : text.slice(0, first)).replace(/<image\b[\s\S]*?<\/image>/gi, "");
    const out = { episodes: items.map((b) => episodeOf(b, showId)).filter(Boolean) };
    const title = tagText(head, "title");
    if (title) out.title = title;
    const img = https((tagAttrs(head, "itunes:image")[0] || {}).href || tagText(text.slice(0, first < 0 ? text.length : first), "url") || tagText(head, "logo") || tagText(head, "icon"));
    if (img.startsWith("https://")) out.art = img;
    return out;
  } catch {
    return { episodes: [] };
  }
}

// ---- 4. models (Episode, keyOf, feedOf) -----------------------------------------------------------------------

const THIRTY_MIN = 30 * 60 * 1000;
const FEED_EPISODES = 30;

// Two FNV-1a 32-bit hashes (different seeds) in base36: short, stable and made of [A-Za-z0-9] only.
function keyOf(guidOrUrl) {
  const s = String(guidOrUrl || "");
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ s.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

// A show's newest episodes (30 at most). Fresh for 30 min; the stale copy answers when the feed does not; a feed that does
// not answer and has no copy gives [].
async function feedOf(show, timeoutMs = TIMEOUT_MS) {
  const key = "feed:" + String(show && show.id);
  const hit = readJson(key);
  if (hit && Date.now() - hit.at < THIRTY_MIN) return hit.data;
  const url = https(show && show.feedUrl);
  if (url.startsWith("https://")) {
    try {
      const r = await kino.fetch(url, { headers: { "User-Agent": "KinoPodcast/" + VERSION }, maxBytes: 400000, timeoutMs });
      if (r.ok) {
        const data = parseFeed(await r.text(), show.id).episodes.sort((x, y) => y.date - x.date).slice(0, FEED_EPISODES);
        if (data.length) {
          putCache(key, data);
          return data;
        }
      }
    } catch {
      /* the stale copy below */
    }
  }
  return hit ? hit.data : [];
}

// ---- 5. catalog (search, home, browse, episodes, resolve) -----------------------------------------------------

// Every Apple Podcasts storefront with a podcast Top (probed 2026-12-17). The first SETTING_COUNT are the `country` setting's
// options, in order (a select holds 20 with Automático); the rest live only in the screen's menu and are kept in kino.storage.
const COUNTRY_NAMES = {
  CO: ["Colombia", "Colombia"], MX: ["México", "Mexico"], AR: ["Argentina", "Argentina"], ES: ["España", "Spain"], CL: ["Chile", "Chile"],
  PE: ["Perú", "Peru"], VE: ["Venezuela", "Venezuela"], EC: ["Ecuador", "Ecuador"], US: ["Estados Unidos", "United States"], BR: ["Brasil", "Brazil"],
  UY: ["Uruguay", "Uruguay"], BO: ["Bolivia", "Bolivia"], PY: ["Paraguay", "Paraguay"], CR: ["Costa Rica", "Costa Rica"], DO: ["República Dominicana", "Dominican Republic"],
  GT: ["Guatemala", "Guatemala"], PA: ["Panamá", "Panama"], SV: ["El Salvador", "El Salvador"], HN: ["Honduras", "Honduras"],
  AF: ["Afganistán","Afghanistan"], AL: ["Albania","Albania"], DE: ["Alemania","Germany"], AO: ["Angola","Angola"],
  AI: ["Anguila","Anguilla"], AG: ["Antigua y Barbuda","Antigua & Barbuda"], SA: ["Arabia Saudí","Saudi Arabia"],
  DZ: ["Argelia","Algeria"], AM: ["Armenia","Armenia"], AU: ["Australia","Australia"], AT: ["Austria","Austria"],
  AZ: ["Azerbaiyán","Azerbaijan"], BS: ["Bahamas","Bahamas"], BB: ["Barbados","Barbados"], BH: ["Baréin","Bahrain"],
  BE: ["Bélgica","Belgium"], BZ: ["Belice","Belize"], BJ: ["Benín","Benin"], BM: ["Bermudas","Bermuda"],
  BY: ["Bielorrusia","Belarus"], BA: ["Bosnia y Herzegovina","Bosnia & Herzegovina"], BW: ["Botsuana","Botswana"],
  BN: ["Brunéi","Brunei"], BG: ["Bulgaria","Bulgaria"], BF: ["Burkina Faso","Burkina Faso"], BT: ["Bután","Bhutan"],
  CV: ["Cabo Verde","Cape Verde"], KH: ["Camboya","Cambodia"], CM: ["Camerún","Cameroon"], CA: ["Canadá","Canada"],
  QA: ["Catar","Qatar"], TD: ["Chad","Chad"], CZ: ["Chequia","Czechia"], CN: ["China","China"], CY: ["Chipre","Cyprus"],
  CG: ["Congo","Congo"], CD: ["Congo (RD)","Congo (DRC)"], KR: ["Corea del Sur","South Korea"],
  CI: ["Côte d’Ivoire","Côte d’Ivoire"], HR: ["Croacia","Croatia"], DK: ["Dinamarca","Denmark"],
  DM: ["Dominica","Dominica"], EG: ["Egipto","Egypt"], AE: ["Emiratos Árabes Unidos","United Arab Emirates"],
  SK: ["Eslovaquia","Slovakia"], SI: ["Eslovenia","Slovenia"], EE: ["Estonia","Estonia"], SZ: ["Esuatini","Eswatini"],
  PH: ["Filipinas","Philippines"], FI: ["Finlandia","Finland"], FJ: ["Fiyi","Fiji"], FR: ["Francia","France"],
  GA: ["Gabón","Gabon"], GM: ["Gambia","Gambia"], GE: ["Georgia","Georgia"], GH: ["Ghana","Ghana"],
  GD: ["Granada","Grenada"], GR: ["Grecia","Greece"], GW: ["Guinea-Bisáu","Guinea-Bissau"], GY: ["Guyana","Guyana"],
  HK: ["Hong Kong","Hong Kong"], HU: ["Hungría","Hungary"], IN: ["India","India"], ID: ["Indonesia","Indonesia"],
  IQ: ["Irak","Iraq"], IE: ["Irlanda","Ireland"], IS: ["Islandia","Iceland"], KY: ["Islas Caimán","Cayman Islands"],
  SB: ["Islas Salomón","Solomon Islands"], TC: ["Islas Turcas y Caicos","Turks & Caicos Islands"],
  VG: ["Islas Vírgenes Británicas","British Virgin Islands"], IL: ["Israel","Israel"], IT: ["Italia","Italy"],
  JM: ["Jamaica","Jamaica"], JP: ["Japón","Japan"], JO: ["Jordania","Jordan"], KZ: ["Kazajistán","Kazakhstan"],
  KE: ["Kenia","Kenya"], KG: ["Kirguistán","Kyrgyzstan"], XK: ["Kosovo","Kosovo"], KW: ["Kuwait","Kuwait"],
  LA: ["Laos","Laos"], LV: ["Letonia","Latvia"], LB: ["Líbano","Lebanon"], LR: ["Liberia","Liberia"],
  LY: ["Libia","Libya"], LT: ["Lituania","Lithuania"], LU: ["Luxemburgo","Luxembourg"], MO: ["Macao","Macao"],
  MK: ["Macedonia del Norte","North Macedonia"], MG: ["Madagascar","Madagascar"], MY: ["Malasia","Malaysia"],
  MW: ["Malaui","Malawi"], MV: ["Maldivas","Maldives"], ML: ["Mali","Mali"], MT: ["Malta","Malta"],
  MA: ["Marruecos","Morocco"], MU: ["Mauricio","Mauritius"], MR: ["Mauritania","Mauritania"],
  FM: ["Micronesia","Micronesia"], MD: ["Moldavia","Moldova"], MN: ["Mongolia","Mongolia"],
  ME: ["Montenegro","Montenegro"], MS: ["Montserrat","Montserrat"], MZ: ["Mozambique","Mozambique"],
  MM: ["Myanmar (Birmania)","Myanmar (Burma)"], NA: ["Namibia","Namibia"], NR: ["Nauru","Nauru"], NP: ["Nepal","Nepal"],
  NI: ["Nicaragua","Nicaragua"], NE: ["Níger","Niger"], NG: ["Nigeria","Nigeria"], NO: ["Noruega","Norway"],
  NZ: ["Nueva Zelanda","New Zealand"], OM: ["Omán","Oman"], NL: ["Países Bajos","Netherlands"],
  PK: ["Pakistán","Pakistan"], PW: ["Palaos","Palau"], PG: ["Papúa Nueva Guinea","Papua New Guinea"],
  PL: ["Polonia","Poland"], PT: ["Portugal","Portugal"], GB: ["Reino Unido","United Kingdom"], RW: ["Ruanda","Rwanda"],
  RO: ["Rumanía","Romania"], RU: ["Rusia","Russia"], KN: ["San Cristóbal y Nieves","St. Kitts & Nevis"],
  VC: ["San Vicente y las Granadinas","St. Vincent & Grenadines"], LC: ["Santa Lucía","St. Lucia"],
  ST: ["Santo Tomé y Príncipe","São Tomé & Príncipe"], SN: ["Senegal","Senegal"], RS: ["Serbia","Serbia"],
  SC: ["Seychelles","Seychelles"], SL: ["Sierra Leona","Sierra Leone"], SG: ["Singapur","Singapore"],
  LK: ["Sri Lanka","Sri Lanka"], ZA: ["Sudáfrica","South Africa"], SE: ["Suecia","Sweden"], CH: ["Suiza","Switzerland"],
  SR: ["Surinam","Suriname"], TH: ["Tailandia","Thailand"], TW: ["Taiwán","Taiwan"], TZ: ["Tanzania","Tanzania"],
  TJ: ["Tayikistán","Tajikistan"], TO: ["Tonga","Tonga"], TT: ["Trinidad y Tobago","Trinidad & Tobago"],
  TN: ["Túnez","Tunisia"], TM: ["Turkmenistán","Turkmenistan"], TR: ["Turquía","Türkiye"], UA: ["Ucrania","Ukraine"],
  UG: ["Uganda","Uganda"], UZ: ["Uzbekistán","Uzbekistan"], VU: ["Vanuatu","Vanuatu"], VN: ["Vietnam","Vietnam"],
  YE: ["Yemen","Yemen"], ZM: ["Zambia","Zambia"], ZW: ["Zimbabue","Zimbabwe"],
};
const COUNTRY_CODES = Object.keys(COUNTRY_NAMES);
const SETTING_COUNT = 19;
const SETTING_CODES = COUNTRY_CODES.slice(0, SETTING_COUNT);
const countryName = (cc) => (COUNTRY_NAMES[cc] || [cc, cc])[String(kino.lang || "").toLowerCase().startsWith("es") ? 0 : 1];

function itemOf(show) {
  const item = { id: show.id, ref: "pod:" + show.id, kind: "podcast", title: show.title };
  if (show.author) item.artist = show.author;
  if (show.art) item.poster = show.art;
  return item;
}

// Mi cola's shows as items, one per show (the episodes themselves play from the queue).
function queueItems() {
  const seen = new Set();
  const out = [];
  for (const e of queueList()) {
    if (seen.has(e.showId)) continue;
    seen.add(e.showId);
    out.push(itemOf({ id: e.showId, title: e.show || e.title, art: e.art }));
  }
  return out;
}

export async function search(query) {
  const q = String((query && query.q) || "").trim();
  if (!q || ["movie", "series", "music"].includes(query && query.type)) return { items: [] }; // iTunes allows ~20 searches a minute
  let shows = await searchShows(q, { cc: countryOf(kino.config, kino.lang) });
  if (!shows.length) shows = await searchShows(q, { cc: "" });
  return { items: shows.map(itemOf) };
}

export async function home() {
  const cc = countryOf(kino.config, kino.lang);
  const rows = [];
  const mine = queueItems();
  if (mine.length) rows.push({ id: "queue", title: t("rowQueue"), items: mine });
  let top = [];
  try {
    top = await topShows(cc);
  } catch (e) {
    kino.log("top failed: " + (e && e.message)); // Mi cola still shows
  }
  if (top.length) rows.push({ id: "top", title: t("rowTop", { country: countryName(cc) }), ref: "top:" + cc, items: top.map(itemOf) });
  return rows;
}

export async function browse(ref, _cursor) {
  const s = String(ref || "");
  const top = /^top:([A-Za-z]{2})$/.exec(s);
  if (top) return { items: (await topShows(top[1])).map(itemOf) };
  if (s.startsWith("q:") && s.trim().length > 2) return { items: (await searchShows(s.slice(2), { cc: "" })).map(itemOf) };
  throw kino.error("not_found", "not a browse ref: " + s.slice(0, 80));
}

async function episodesOf(id) {
  const show = await lookupShow(id); // a ref carries only the id, and the Top has no feedUrl: the lookup (cached) gives it
  if (!show) throw kino.error("not_found", "unknown podcast " + id, { userMessage: t("noEpisodes") });
  return { show, list: await feedOf(show) };
}

// (season, number) of every episode, stable when the feed gains a newer one (Kino keys saved positions and watched marks by them).
// itunes:episode/season when the publisher set them; else season = the year (mod 1000: Kino's seasons end at 999) and
// number = day of the year x 10 + rank among that day's episodes (by key, 0-9); an undated one gets season 0 and a number from its key.
function numbering(list) {
  const days = {};
  const dayKey = (e) => new Date(e.date).toISOString().slice(0, 10);
  for (const e of list) if (!(e.number > 0) && e.date > 0) (days[dayKey(e)] = days[dayKey(e)] || []).push(e.key);
  for (const k of Object.keys(days)) days[k].sort();
  return list.map((e) => {
    if (e.number > 0) return [e.season > 0 ? e.season : 1, e.number];
    if (!(e.date > 0)) return [0, (parseInt(keyOf(e.key), 36) % 99999) + 1]; // 99999: Kino's episode limit
    const year = new Date(e.date).getUTCFullYear();
    const doy = Math.floor((e.date - Date.UTC(year, 0, 1)) / 86400000) + 1;
    return [year % 1000, doy * 10 + Math.min(9, days[dayKey(e)].indexOf(e.key))];
  });
}

export async function episodes(ref) {
  const m = /^pod:(\d{1,20})$/.exec(String(ref || ""));
  if (!m) throw kino.error("not_found", "not a podcast ref: " + String(ref).slice(0, 80));
  const { show, list } = await episodesOf(m[1]);
  if (!list.length) throw kino.error("not_found", "no episodes in " + m[1], { userMessage: t("noEpisodes") });
  const nums = numbering(list);
  const series = { title: show.title };
  if (show.art) series.poster = show.art;
  return {
    series,
    episodes: list.map((e, i) => {
      const [season, number] = nums[i];
      const ep = { season, number, ref: `ep:${show.id}:${e.key}`, title: e.title.slice(0, 200) };
      const still = e.art || show.art;
      if (still) ep.still = still;
      if (e.secs) ep.runtimeMinutes = Math.max(1, Math.min(1000, Math.round(e.secs / 60)));
      return ep;
    }),
  };
}

const MIMES = { "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/mp3": "audio/mpeg", "audio/x-mp3": "audio/mpeg", "audio/aacp": "audio/aac" };
function mimeOf(type) {
  const m = String(type || "").split(";")[0].trim().toLowerCase();
  return /^audio\/[a-z0-9.+-]+$/.test(m) ? MIMES[m] || m : undefined;
}

export async function resolve(ref) {
  const m = /^ep:(\d{1,20}):([A-Za-z0-9_-]{1,64})$/.exec(String(ref || ""));
  if (!m) throw kino.error("not_found", "unknown ref " + String(ref).slice(0, 80));
  // What Mi cola, the history, the session or a cached feed kept plays with no network (also an episode the 30-newest window left
  // behind); then a followed show's own feed; the iTunes lookup only when neither has it.
  let ep = storedEp(String(ref), true);
  if (!ep) {
    const f = following().find((s) => s.id === m[1] && s.feedUrl);
    if (f) ep = (await feedOf(f)).find((e) => e.key === m[2]);
  }
  if (!ep) ep = (await episodesOf(m[1])).list.find((e) => e.key === m[2]);
  if (!ep) throw kino.error("not_found", "episode not found", { userMessage: t("noAudio") });
  const stream = { url: ep.audio };
  const mime = mimeOf(ep.mime);
  if (mime) stream.mime = mime;
  return stream;
}

export { parseFeed, feedOf, keyOf, searchShows, lookupShow, topShows, countryOf, safeSet, readJson, TEXTS, t };

// ---- 6. memory (queue, follows, history, session, pin) --------------------------------------------------------

const QUEUE_MAX = 50;
const FOLLOW_MAX = 100;
const HIST_MAX = 30;
const PENDING_MAX = 30;
const REFS_MAX = 100; // refs of the session kept
const URL_MAX = 150; // art and feed addresses longer than this are dropped, so the user keys stay small
const isStr = (x) => typeof x === "string" && x.length > 0;
const isEp = (x) => !!x && typeof x === "object" && isStr(x.key) && isStr(x.showId) && isStr(x.title);
const isShow = (x) => !!x && typeof x === "object" && isStr(x.id) && isStr(x.title);
const refOfEp = (e) => `ep:${e.showId}:${e.key}`;
const same = (a, b) => a.showId === b.showId && a.key === b.key;

// An episode as it is kept: small, with the show's title (for the queue's row and the entries) and the audio, so it still plays
// after its feed has moved past it.
function reduceEp(e, show) {
  const o = { key: String(e.key), showId: String(e.showId), title: String(e.title).slice(0, 150), date: Number.isFinite(e.date) ? e.date : 0 };
  const sh = String(e.show || show || "").slice(0, 80);
  if (sh) o.show = sh;
  if (isStr(e.art) && e.art.length <= URL_MAX) o.art = e.art;
  if (e.secs > 0) o.secs = e.secs;
  // shortcut: a tracking URL longer than 400 characters is not kept, so that episode resolves only from the feed's 30-episode window.
  if (isStr(e.audio) && e.audio.length <= 400) o.audio = e.audio;
  if (isStr(e.mime)) o.mime = e.mime.slice(0, 40);
  return o;
}

function listOf(key, ok, max) {
  const v = readJson(key);
  return Array.isArray(v) ? v.filter(ok).slice(0, max) : [];
}
const save = (key, list) => safeSet(key, JSON.stringify(list));

const queueList = () => listOf("q1", isEp, QUEUE_MAX);
const queueHas = (key) => queueList().some((e) => e.key === key);
const queueTotalSecs = () => queueList().reduce((n, e) => n + (e.secs || 0), 0);

// Appends; a full queue refuses the new one (50 at most) and an episode already there stays where it is.
function queueAdd(ep, show) {
  if (!isEp(ep)) return false;
  const list = queueList();
  if (list.some((e) => same(e, ep))) return true;
  if (list.length >= QUEUE_MAX) return false;
  return save("q1", [...list, reduceEp(ep, show)]);
}

function queueRemove(key) {
  const list = queueList();
  const rest = list.filter((e) => e.key !== key);
  if (rest.length !== list.length) save("q1", rest);
}

// Moves an episode up (delta < 0) or down (delta > 0) by that many places, stopping at the ends.
function queueMove(key, delta) {
  const list = queueList();
  const from = list.findIndex((e) => e.key === key);
  if (from < 0) return;
  const to = Math.max(0, Math.min(list.length - 1, from + Math.trunc(Number(delta) || 0)));
  if (to === from) return;
  list.splice(to, 0, ...list.splice(from, 1));
  save("q1", list);
}

const following = () => listOf("fol1", isShow, FOLLOW_MAX);
const seenMap = () => {
  const v = readJson("seen1");
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
};

// A new follow counts as seen up to now, so only what comes out afterwards is new.
function follow(show) {
  if (!isShow(show)) return;
  const slim = { id: String(show.id), title: String(show.title).slice(0, 80) };
  if (isStr(show.author)) slim.author = show.author.slice(0, 40);
  if (isStr(show.art) && show.art.length <= URL_MAX) slim.art = show.art;
  if (isStr(show.feedUrl) && show.feedUrl.length <= 200) slim.feedUrl = show.feedUrl;
  if (!(slim.id in seenMap())) markSeen(slim.id, Date.now());
  save("fol1", [slim, ...following().filter((s) => s.id !== slim.id)].slice(0, FOLLOW_MAX));
}

function unfollow(id) {
  save("fol1", following().filter((s) => s.id !== String(id)));
  const seen = seenMap();
  if (String(id) in seen) {
    delete seen[String(id)];
    save("seen1", seen);
  }
}

function markSeen(id, date) {
  const d = Number(date);
  if (!Number.isFinite(d)) return;
  const seen = seenMap();
  seen[String(id)] = Math.max(d, Number(seen[String(id)]) || 0);
  save("seen1", seen);
}

const isHist = (x) => !!x && typeof x === "object" && isEp(x.ep);
const historyList = () => listOf("hist1", isHist, HIST_MAX);

function recordPlayed(ep, pos) {
  if (!isEp(ep)) return;
  const entry = { ep: reduceEp(ep), at: Date.now() };
  if (pos && pos.posMs >= 0) entry.posMs = pos.posMs;
  if (pos && pos.durMs > 0) entry.durMs = pos.durMs;
  save("hist1", [entry, ...historyList().filter((h) => !same(h.ep, ep))].slice(0, HIST_MAX));
}

// New episodes of the followed shows, from the cached feeds only (the screen refreshes them): newer than what was seen, not in
// the queue or the history, newest first, once each.
function newEpisodes() {
  const seen = seenMap();
  const skip = new Set([...queueList().map(refOfEp), ...historyList().map((h) => refOfEp(h.ep))]);
  const out = [];
  for (const s of following()) {
    const hit = readJson("feed:" + s.id);
    const list = hit && Array.isArray(hit.data) ? hit.data : [];
    for (const e of list) {
      if (!isEp(e) || !(e.date > (Number(seen[s.id]) || 0))) continue;
      const ref = refOfEp(e);
      if (skip.has(ref)) continue;
      skip.add(ref);
      out.push(reduceEp({ ...e, art: e.art || s.art }, s.title));
    }
  }
  return out.sort((a, b) => b.date - a.date);
}

function startSession(s) {
  if (!s) return;
  safeSet("sess1", JSON.stringify({
    kind: "list",
    refs: (Array.isArray(s.refs) ? s.refs : []).slice(-REFS_MAX),
    pending: (Array.isArray(s.pending) ? s.pending : []).filter(isEp).slice(0, PENDING_MAX).map((e) => reduceEp(e)),
    at: s.at,
  }));
}

function readSession() {
  const s = readJson("sess1");
  return s && typeof s === "object" && Array.isArray(s.refs) && Array.isArray(s.pending) ? s : null;
}

const pinAsked = () => readJson("pin1") === 1;
const setPinAsked = () => safeSet("pin1", "1");

// The episode a ref names, as Mi cola, the history, the session's pending list or a cached feed kept it; undefined if none did.
// With `playable`, only an episode with an https audio counts.
function storedEp(ref, playable) {
  const m = /^ep:(\d{1,20}):([A-Za-z0-9_-]{1,64})$/.exec(String(ref || ""));
  if (!m) return undefined;
  const at = (e) => isEp(e) && e.showId === m[1] && e.key === m[2] && (!playable || /^https:\/\//.test(e.audio));
  return (
    queueList().find(at) ||
    (historyList().find((h) => at(h.ep)) || {}).ep ||
    (readSession() || { pending: [] }).pending.find(at) ||
    ((readJson("feed:" + m[1]) || {}).data || []).find(at)
  );
}

export { queueList, queueAdd, queueRemove, queueMove, queueTotalSecs, queueHas, follow, unfollow, following, markSeen, newEpisodes, recordPlayed, historyList, startSession, readSession, pinAsked, setPinAsked };

// ---- 7. queue (upNext, playerEvent) ---------------------------------------------------------------------------

const UPNEXT_MAX = 50;
const DONE_AT = 0.95;

function entryOf(e) {
  const o = { ref: refOfEp(e), title: e.title };
  if (e.show) o.artist = e.show;
  if (e.art) o.still = e.art;
  if (e.secs) o.runtimeMinutes = Math.max(1, Math.min(1000, Math.round(e.secs / 60)));
  return o;
}

// What plays when Kino's queue runs out. The saved list counts only when `current` is one of its episodes, so an old list never
// comes back on its own. Never asks iTunes and never throws.
export async function upNext({ current } = {}) {
  try {
    const ref = String((current && current.ref) || "");
    if (!ref) return { tracks: [] };
    const s = readSession();
    const mine = !!s && s.refs.includes(ref);
    const deliver = (eps, base) => {
      startSession({ ...base, refs: [...base.refs, ...eps.map(refOfEp)], at: Date.now() });
      return { tracks: eps.map(entryOf) };
    };
    if (mine && s.pending.length) return deliver(s.pending.slice(0, UPNEXT_MAX), { ...s, pending: s.pending.slice(UPNEXT_MAX) });
    // The session holds a few pending: the rest of Mi cola (live, 50 at most) goes on after them.
    const q = queueList();
    const at = q.findIndex((e) => refOfEp(e) === ref);
    if (at >= 0) {
      const seen = new Set(mine ? s.refs : [ref]);
      const rest = q.slice(at + 1).filter((e) => !seen.has(refOfEp(e))).slice(0, UPNEXT_MAX);
      if (rest.length) return deliver(rest, { refs: mine ? s.refs : [ref], pending: [] });
    }
    if (kino.config.get("autoplay") === false) return { tracks: [] };
    const skip = new Set([ref, ...(mine ? s.refs : [])]);
    const fresh = newEpisodes().filter((e) => !skip.has(refOfEp(e))).slice(0, UPNEXT_MAX);
    if (!fresh.length) return { tracks: [] };
    return deliver(fresh, { refs: mine ? s.refs : [ref], pending: [] });
  } catch (e) {
    kino.log("upNext failed: " + (e && e.message));
    return { tracks: [] };
  }
}

// The episode behind a ref: what is kept of it, else a bare one made from the ref and the title.
function knownEp(ref, title) {
  const m = /^ep:(\d{1,20}):([A-Za-z0-9_-]{1,64})$/.exec(String(ref || ""));
  if (!m) return null;
  const found = storedEp(ref);
  return found ? reduceEp(found) : { key: m[2], showId: m[1], title: String(title || m[2]).slice(0, 200), date: 0 };
}

async function justPlayed(prev) {
  try {
    if (!kino.player || !kino.player.queue) return false;
    const h = ((await kino.player.queue.list()) || {}).history;
    const last = Array.isArray(h) ? h[h.length - 1] : null;
    return !!last && last.ref === refOfEp(prev);
  } catch {
    return false; // no queue to read: nothing leaves Mi cola (the 95 % rule still applies)
  }
}

// trackChanged: the new episode goes to the history and the one before it, if it was in Mi cola, leaves it (that is the
// "listened" signal). A context with position and duration (only a visible player has them) saves the progress card and, from
// 95 %, takes the episode off Mi cola. Never throws.
export async function playerEvent(event, ctx) {
  try {
    if (event && event.type === "trackChanged" && event.track) {
      const ep = knownEp(event.track.ref, event.track.title);
      if (ep) {
        const prev = historyList()[0];
        recordPlayed(ep);
        // Only an episode Kino itself just finished (the last of its history) leaves Mi cola: a fresh start does not drop the last one played.
        if (prev && !same(prev.ep, ep) && (await justPlayed(prev.ep))) queueRemove(prev.ep.key);
      }
    }
    const pos = Number(ctx && ctx.positionMs);
    const dur = Number(ctx && ctx.durationMs);
    const ep = ctx && ctx.positionMs != null && ctx.durationMs != null && Number.isFinite(pos) && Number.isFinite(dur) && dur > 0 ? knownEp(ctx.ref || (event && event.track && event.track.ref)) : null;
    if (ep) {
      const fraction = Math.min(1, Math.max(0, pos / dur));
      if (fraction >= DONE_AT) queueRemove(ep.key); // before the card, so a refused set never skips it
      if (kino.progress && typeof kino.progress.set === "function") {
        const card = { id: `${ep.showId}_${ep.key}`, fraction, doneAt: DONE_AT, title: ep.title, resume: { ref: refOfEp(ep) } };
        if (ep.show) card.label = ep.show.slice(0, 80);
        await kino.progress.set(card);
      }
    }
  } catch (e) {
    kino.log("playerEvent failed: " + (e && e.message));
  }
  return null;
}

// ---- 8. screen (P3, Mi cola) ----------------------------------------------------------------------------------
// `screen()` only draws; whatever loads runs in `screenEvent`. Mi cola, the history and the pin flag live in storage, so every
// press that changes them answers a state patch (`rev`), the only thing that makes Kino redraw.
// State: { tab: "queue"|"new"|"search", show?, home?, results?, top?, topFailed?, error?, edit?, rev?, pinRev? }. The podcast route
// (pushed by `show`, popped by `back`) draws `state.show`, a reduced show; its episodes come from the feed cache `show` filled.
const tw = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const SIZES = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const snap = (n) => SIZES.find((x) => x >= n) || SIZES[SIZES.length - 1];
const dp = (v) => Math.min(400, Math.max(0, Math.round(Number(v)) || 0));
const SCREEN_TABS = ["queue", "following", "search"];
const OPEN_MAX = 6; // followed shows checked per open (a fresh cache costs no fetch)
const OPEN_PARALLEL = 4;
const OPEN_BUDGET_MS = 10000; // no new feed starts after this: Kino cuts a call at 20 s
const OPEN_FEED_MS = 5000; // one feed's timeout, so the last one started still ends well before 20 s
const SHOW_EPS_MAX = 30;
const RESULTS_MAX = 25;
const ID_OK = /^[A-Za-z0-9._~-]+$/;

function look(c) {
  const insets = c.insets && typeof c.insets === "object" ? c.insets : {};
  const caps = Array.isArray(c.caps) ? c.caps : [];
  const tv = c.device === "tv";
  return { tv, focus: tv && caps.includes("focusDetails"), immersive: caps.includes("immersive") && !tv, top: dp(insets.top) };
}

const initials = (name) => (String(name).match(/[\p{L}\p{N}]+/gu) || []).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

// A picture draws only over https (an http one would drop the node); anything else leaves the initials.
function avatar(key, name, art, radius = 20) {
  const n = { type: "CircleAvatar", key, radius, labelText: String(name).slice(0, 80) };
  if (typeof art === "string" && /^https:\/\//i.test(art)) n.image = art;
  const ini = initials(name);
  if (ini) n.text = ini;
  else n.icon = "music";
  return n;
}

const BUSY = [{ show: "busy" }, { hide: "body" }];
const LOADED = [{ hide: "busy" }, { show: "body" }];
const press = (event, arg) => ({ ui: BUSY, event, ...(arg !== undefined ? { arg } : {}) });
const busyNode = () => ({ type: "Column", key: "busy", hidden: true, gap: 12, children: [
  { type: "Skeleton", key: "skBusy1", shape: "block", height: 120 },
  { type: "Skeleton", key: "skBusy2", shape: "line", lines: 2 },
  { type: "Skeleton", key: "skBusy3", shape: "line", lines: 2 },
] });
const skeletons = () => ({ type: "Column", key: "skeleton", gap: 12, children: [
  { type: "Skeleton", key: "skHead", shape: "line", lines: 2 },
  { type: "Skeleton", key: "skResume", shape: "block", height: 120 },
  { type: "Skeleton", key: "skLine1", shape: "line", lines: 2 },
  { type: "Skeleton", key: "skLine2", shape: "line", lines: 2 },
  { type: "Skeleton", key: "skLine3", shape: "line", lines: 2 },
] });

// ---- events ----

// Checks the followed shows: OPEN_MAX at most, rotating (rot1 holds where the next open starts), OPEN_PARALLEL at a time. feedOf
// skips a fresh cache and never asks iTunes (a followed show keeps its feedUrl).
async function refreshFollowed() {
  const list = following();
  if (!list.length) return;
  let rot = Number(readJson("rot1")) || 0;
  if (rot < 0 || rot >= list.length) rot = 0;
  const pick = Array.from({ length: Math.min(OPEN_MAX, list.length) }, (_, i) => list[(rot + i) % list.length]);
  const todo = [...pick];
  const t0 = Date.now();
  const worker = async () => {
    while (Date.now() - t0 < OPEN_BUDGET_MS && todo.length) {
      const s = todo.shift();
      try {
        await feedOf(s, OPEN_FEED_MS);
      } catch (e) {
        kino.log("feed failed: " + (e && e.message));
      }
    }
  };
  await Promise.all(Array.from({ length: OPEN_PARALLEL }, worker));
  // What was not tried (the time ran out) keeps its cache and is the first of the next open.
  safeSet("rot1", String((rot + pick.length - todo.length) % list.length));
}

async function openHome(state) {
  const tab = SCREEN_TABS.includes(state.tab) ? state.tab : "queue";
  try {
    await refreshFollowed();
    // First run (nothing queued, nothing followed): the Top of the country fills "Para empezar"; it is cached 6 h and never asks the iTunes search API.
    let start;
    if (firstRun()) {
      try {
        start = (await topShows(countryNow(state))).slice(0, START_MAX).map(slimShow);
      } catch (e) {
        kino.log("start top failed: " + (e && e.message));
      }
    }
    return { state: { tab, home: { at: Date.now() }, error: false, ...(start ? { start } : {}) } };
  } catch (e) {
    kino.log("open failed: " + (e && e.message));
    return { state: { tab, error: true } };
  }
}

const BUSY_EVENTS = ["open", "retry", "tab", "search", "show", "follow", "cat", "country"];
const START_MAX = 9;
const HOME_MAX = 10; // "Nuevos de lo que sigues" rows (5 nodes each)
const HOME_CAND = 24;
const HOME_SHOWS = 20; // covers of followed shows drawn (3 nodes each)
const firstRun = () => !queueList().length && !following().length;
// [label es, label en, search term es, search term en]
const CATS = [["Noticias", "News", "noticias", "news"], ["Historia", "History", "historia", "history"], ["Comedia", "Comedy", "comedia", "comedy"], ["Deportes", "Sports", "deportes", "sports"],
  ["Ciencia", "Science", "ciencia", "science"], ["Sociedad y cultura", "Society & culture", "sociedad y cultura", "society and culture"], ["Tecnología", "Technology", "tecnología", "technology"], ["Infantil", "Kids", "infantil", "kids"]];

// A show as the state carries it: small, https art only, no raw iTunes.
function slimShow(s) {
  const o = { id: String(s.id), title: String(s.title).slice(0, 80) };
  if (isStr(s.author)) o.author = s.author.slice(0, 40);
  if (isStr(s.art) && /^https:\/\//i.test(s.art) && s.art.length <= URL_MAX) o.art = s.art;
  if (isStr(s.feedUrl) && s.feedUrl.length <= 200) o.feedUrl = s.feedUrl;
  return o;
}

// The state's cc wins: kino.config may still hold the old value right after the setting changes.
const countryNow = (state) => (state && typeof state.cc === "string" && state.cc ? state.cc : countryOf(kino.config, kino.lang));
const typedText = (e) => String(e.value || e.arg || (e.state && e.state.inputs && e.state.inputs.q) || "").replace(/\s+/g, " ").trim().slice(0, 100);

async function loadTop(state) {
  try {
    return { top: (await topShows(countryNow(state))).slice(0, RESULTS_MAX).map(slimShow), topFailed: false };
  } catch (err) {
    kino.log("top failed: " + (err && err.message));
    return { topFailed: true };
  }
}

async function runSearch(text, state) {
  try {
    let list = await searchShows(text, { cc: countryNow(state) });
    const world = !list.length;
    if (world) list = await searchShows(text, { cc: "" });
    return { state: { results: { q: text, list: list.slice(0, RESULTS_MAX).map(slimShow), world: world && list.length > 0 } } };
  } catch (err) {
    kino.log("search failed: " + (err && err.message));
    return { state: { results: { q: text, list: [], failed: true } } };
  }
}

// The show to open, from what the screen holds; the lookup runs only here or on follow, only when the feed address is missing.
async function withFeed(s) {
  if (s.feedUrl) return slimShow(s);
  try {
    const found = await lookupShow(s.id);
    if (found) return slimShow({ ...s, ...found });
  } catch (err) {
    kino.log("lookup failed: " + (err && err.message));
  }
  return slimShow(s);
}

const showEps = (s) => (s && ((readJson("feed:" + s.id) || {}).data || []).filter(isEp).slice(0, SHOW_EPS_MAX).map((e) => reduceEp({ ...e, art: e.art || s.art }, s.title))) || [];

// The events that do network work: whatever they answer (even nothing) hides the skeleton their press showed.
export async function screenEvent(ev) {
  const name = ev && ev.name;
  if (!BUSY_EVENTS.includes(name)) return handleEvent(ev);
  let r = null;
  try {
    r = await handleEvent(ev);
  } catch (err) {
    kino.log(name + " failed: " + (err && err.message));
  }
  return { ...(r || {}), ui: LOADED };
}

// go.play's id, [A-Za-z0-9._~-], and the progress id are the same: showId_key.
const idOfEp = (e) => `${e.showId}_${e.key}`.replace(/[^A-Za-z0-9._~-]/g, "-").slice(0, 128);
const playOf = (e) => ({ go: { play: { ref: refOfEp(e), kind: "podcast", id: idOfEp(e), title: e.title.slice(0, 200) } } });
const bump = (state) => ({ state: { rev: (Number(state.rev) || 0) + 1 } });
const FULL_TOAST = () => tw("La cola está llena (50)", "The queue is full (50)");

// Plays the episode `key` of a drawn list; the rest of the list from there on is the session. An unknown key only redraws.
function playFrom(list, key, state) {
  const i = list.findIndex((x) => x.key === key);
  if (i < 0) return bump(state);
  startSession({ refs: [refOfEp(list[i])], pending: list.slice(i + 1), at: Date.now() });
  return playOf(list[i]);
}

async function handleEvent(ev) {
  const e = ev && typeof ev === "object" ? ev : {};
  const state = e.state && typeof e.state === "object" ? e.state : {};
  const arg = String(e.arg === undefined ? "" : e.arg);
  switch (e.name) {
    case "open":
    case "retry":
      return openHome(state);
    case "tab": {
      const id = String(e.arg || e.value || ""); // buttons send arg, the bars send value
      if (!SCREEN_TABS.includes(id)) return null;
      return { state: { tab: id, ...(id === "search" && !state.top ? await loadTop(state) : {}) } };
    }
    case "search": {
      const text = typedText(e);
      return text ? runSearch(text, state) : { state: { results: false } }; // an empty submit brings the Top back
    }
    case "cat": {
      const c = CATS.find((x) => x[2] === arg || x[3] === arg);
      if (!c) return null;
      const r = await runSearch(c[String(kino.lang || "").toLowerCase().startsWith("es") ? 2 : 3], state);
      return { state: { tab: "search", ...r.state } };
    }
    case "country": {
      const more = /^more(\d*)$/.exec(arg);
      if (!arg || more) {
        // A menu keeps 8 items: Automático + 6 countries + "more"; then 7 + "more" each; the last page holds the rest.
        const one = (c) => ({ label: COUNTRY_NAMES[c][0], labelEn: COUNTRY_NAMES[c][1], icon: "language", onTap: { event: "country", arg: c } });
        const page = more ? Number(more[1] || 1) : 0;
        const from = page ? 6 + (page - 1) * 7 : 0;
        const list = COUNTRY_CODES.slice(from, from + (page ? 7 : 6));
        const next = from + list.length < COUNTRY_CODES.length ? [{ ...tw("Más países…", "More countries…", "label"), icon: "expand_more", onTap: { event: "country", arg: "more" + (page + 1) } }] : [];
        const auto = page ? [] : [{ ...tw("Automático", "Automatic", "label"), icon: "language", onTap: { event: "country", arg: "auto" } }];
        return { menu: { title: "País", titleEn: "Country", items: [...auto, ...list.map(one), ...next] } };
      }
      if (arg !== "auto" && !COUNTRY_CODES.includes(arg)) return null;
      // Kino drops a config value the select does not list: a country past SETTING_CODES is kept in kino.storage, the setting on auto.
      const inSetting = arg === "auto" || SETTING_CODES.includes(arg);
      if (inSetting) {
        try {
          kino.storage.remove(PICKED_CC);
        } catch (_) {}
      } else safeSet(PICKED_CC, arg);
      const cc = arg === "auto" ? countryOf({ get: () => "auto" }, kino.lang) : arg;
      const next = { ...state, cc };
      const patch = { cc };
      if (state.tab === "search" || Array.isArray(state.top)) Object.assign(patch, { top: false }, await loadTop(next));
      if (firstRun()) {
        try {
          patch.start = (await topShows(cc)).slice(0, START_MAX).map(slimShow);
        } catch (err) {
          kino.log("start top failed: " + (err && err.message));
        }
      }
      if (state.results && state.results.q) Object.assign(patch, (await runSearch(state.results.q, next)).state);
      return { state: patch, config: { country: inSetting ? arg : "auto" } };
    }
    case "show": {
      const found = [...(Array.isArray(state.start) ? state.start : []), ...(state.results && Array.isArray(state.results.list) ? state.results.list : []), ...(Array.isArray(state.top) ? state.top : []), ...following()].find((x) => x && String(x.id) === arg);
      if (!found || !isShow(found)) return null;
      const s = await withFeed(found);
      if (s.feedUrl && found.id && following().some((x) => x.id === s.id && !x.feedUrl)) follow(s); // a followed show gains its feed
      try {
        await feedOf(s);
      } catch (err) {
        kino.log("feed failed: " + (err && err.message));
      }
      return { state: { show: s }, route: { push: "podcast", params: { id: s.id } } };
    }
    case "back":
      return { route: { pop: true } };
    case "follow": {
      if (!isShow(state.show)) return null;
      const s = await withFeed(state.show);
      if (!s.feedUrl) return { toast: tw("No pudimos cargar este podcast ahora; inténtalo de nuevo.", "We couldn't load this podcast right now; try again.") }; // without a feed it would never refresh
      follow(s);
      return { state: { show: s, rev: (Number(state.rev) || 0) + 1 } };
    }
    case "unfollow":
      unfollow(arg || (state.show && state.show.id));
      return bump(state);
    case "playH":
      return playFrom(homeCandidates(), arg, state);
    case "addH": {
      const found = homeCandidates().find((x) => x.key === arg);
      if (!found) return bump(state);
      return { ...bump(state), ...(queueAdd(found) ? {} : { toast: FULL_TOAST() }) };
    }
    case "playS":
      return playFrom(showEps(state.show), arg, state);
    case "addS": {
      const found = showEps(state.show).find((x) => x.key === arg);
      if (!found) return bump(state);
      return { ...bump(state), ...(queueAdd(found) ? {} : { toast: FULL_TOAST() }) };
    }
    case "playQ": {
      const q = queueList();
      const i = q.findIndex((x) => x.key === arg); // by key: the drawn rows may be older than the queue
      if (i < 0) return bump(state);
      // The queue from this episode on is the session upNext hands over; a ref outside it never brings the list back.
      startSession({ refs: [refOfEp(q[i])], pending: q.slice(i + 1), at: Date.now() });
      return playOf(q[i]);
    }
    case "resume": {
      const h = historyList()[0];
      if (!h) return null;
      startSession({ refs: [refOfEp(h.ep)], pending: [], at: Date.now() });
      return playOf(h.ep);
    }
    case "edit":
      return { state: { edit: !state.edit } };
    case "up":
    case "down":
      queueMove(arg, e.name === "up" ? -1 : 1);
      return bump(state);
    case "rm":
      queueRemove(arg);
      return bump(state);
    case "pinYes":
    case "pinNo":
      setPinAsked();
      return e.name === "pinYes" ? { state: { pinRev: 1 }, go: { addShortcut: true } } : { state: { pinRev: 1 } };
    default:
      return null;
  }
}

// ---- drawing ----

const minutes = (secs) => {
  const m = Math.max(1, Math.round(secs / 60));
  return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0") + " min";
};
const countryChip = (state, key) => ({ type: "Row", key: key + "Row", children: [
  { type: "TextButton", key, icon: "language", labelText: countryName(countryNow(state)) + " ▾", labelTextEn: countryName(countryNow(state)) + " ▾", onPressed: { event: "country" } },
] });
const heading = (key, es, en) => ({ type: "Text", key, style: "h5", bold: true, ...tw(es, en) });
const subOf = (e) => [e.show, e.secs > 0 ? minutes(e.secs) : ""].filter(Boolean).join(" · ");

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? tw("Buenos días", "Good morning") : h < 19 ? tw("Buenas tardes", "Good afternoon") : tw("Buenas noches", "Good evening");
}

// flat on purpose (a Column, no Card): Kino's node depth is limited
const pinInvite = () => ({ type: "Column", key: "pin", background: "surfaceVariant", radius: "large", padding: 16, gap: 12, children: [
  { type: "Row", key: "pin-r", crossAxisAlignment: "center", gap: 12, children: [
    { type: "CircleAvatar", key: "pin-av", icon: "music", radius: 20, labelText: "Kino Podcast" },
    { type: "Text", key: "pin-h", style: "p", bold: true, flex: 1, ...tw("Agrega Kino Podcast a tu pantalla de inicio", "Add Kino Podcast to your home screen") },
  ] },
  { type: "Text", key: "pin-s", style: "caption", color: "muted", ...tw("Ábrelo de un toque, sin buscarlo en Kino.", "Open it with one tap, without looking for it in Kino.") },
  { type: "Row", key: "pin-b", fill: true, justify: "end", gap: 8, children: [
    { type: "TextButton", key: "pin-no", ...tw("Ahora no", "Not now", "labelText"), onPressed: { event: "pinNo" } },
    { type: "ElevatedButton", key: "pin-yes", icon: "add", ...tw("Agregar", "Add", "labelText"), onPressed: { event: "pinYes" } },
  ] },
] });

const retryCard = () => ({ type: "Column", key: "failed", gap: 12, crossAxisAlignment: "center", padding: 16, children: [
  { type: "errorState", key: "failedState", icon: "warning", ...tw("No pudimos cargar tu cola", "We couldn't load your queue", "title"), ...tw("Revisa tu conexión e inténtalo otra vez.", "Check your connection and try again.") },
  { type: "ElevatedButton", key: "failedRetry", icon: "refresh", ...tw("Reintentar", "Try again", "labelText"), onPressed: press("retry") },
] });

// Sigue escuchando: the last episode played, with its bar and the minutes left when Kino knows the position.
async function resumeCard() {
  const h = historyList()[0];
  if (!h) {
    return { type: "Column", key: "resume", gap: 8, padding: 16, radius: "large", background: "primaryContainer", children: [
      { type: "Text", key: "resume-h", style: "h5", bold: true, ...tw("Empieza tu cola", "Start your queue") },
      { type: "Text", key: "resume-s", style: "caption", ...tw("Busca un podcast y agrega episodios con +.", "Find a podcast and add episodes with +.") },
      { type: "TextButton", key: "resume-go", icon: "search", ...tw("Buscar", "Search", "labelText"), onPressed: { event: "tab", arg: "search" } },
    ] };
  }
  const e = h.ep;
  let fraction = h.durMs > 0 && h.posMs >= 0 ? h.posMs / h.durMs : 0;
  try {
    const p = kino.progress && typeof kino.progress.get === "function" ? await kino.progress.get(idOfEp(e)) : null;
    if (p && typeof p.fraction === "number" && !p.done) fraction = p.fraction;
  } catch {
    /* no position: the card goes without a bar */
  }
  fraction = Math.min(1, Math.max(0, Number(fraction) || 0));
  const secs = e.secs > 0 ? e.secs : h.durMs > 0 ? h.durMs / 1000 : 0;
  const left = fraction > 0 && fraction < 1 && secs > 0 ? Math.max(1, Math.round((secs * (1 - fraction)) / 60)) : 0;
  return { type: "Column", key: "resume", gap: 8, padding: 16, radius: "large", background: "primaryContainer", children: [
    { type: "Text", key: "resume-tag", style: "label", bold: true, ...(left ? tw("SIGUE ESCUCHANDO · TE QUEDAN " + left + " MIN", "KEEP LISTENING · " + left + " MIN LEFT") : tw("SIGUE ESCUCHANDO", "KEEP LISTENING")) },
    { type: "Row", key: "resume-r", gap: 12, crossAxisAlignment: "center", children: [
      avatar("resume-av", e.show || e.title, e.art, 28),
      { type: "Column", key: "resume-t", flex: 1, gap: 4, children: [
        { type: "Text", key: "resume-name", style: "h5", bold: true, maxLines: 2, text: e.title },
        ...(e.show ? [{ type: "Text", key: "resume-show", style: "caption", maxLines: 1, text: e.show }] : []),
      ] },
      { type: "IconButton", key: "resume-play", icon: "play", ...tw("Seguir escuchando", "Keep listening", "labelText"), onPressed: { event: "resume" } },
    ] },
    ...(fraction > 0 && fraction < 1 ? [{ type: "LinearProgressIndicator", key: "resume-bar", value: fraction }] : []),
  ] };
}

function queueSection(state) {
  const q = queueList();
  const edit = !!state.edit && q.length > 0;
  const total = queueTotalSecs();
  const head = { type: "Row", key: "qHead", crossAxisAlignment: "center", gap: 8, children: [
    { ...heading("qTitle", "A continuación", "Up next"), flex: 1 },
    ...(total > 0 ? [{ type: "Text", key: "qTotal", style: "caption", color: "muted", text: minutes(total) }] : []),
    ...(q.length ? [{ type: "TextButton", key: "qEdit", ...(edit ? tw("Listo", "Done", "labelText") : tw("Editar", "Edit", "labelText")), onPressed: { event: "edit" } }] : []),
  ] };
  if (!q.length) return [head, { type: "emptyState", key: "qEmpty", icon: "list", ...tw("Tu cola está vacía", "Your queue is empty", "title"), ...tw("Agrega episodios con + y escúchalos en orden.", "Add episodes with + and listen in order.") }];
  // 2 nodes a row (6 while editing): 50 rows stay far under Kino's 600-node limit.
  return [head, ...q.map((e, i) => {
    const tile = { type: "ListTile", key: "q-" + i, title: `${i + 1}. ${e.title}`, subtitle: subOf(e) || undefined, leading: avatar("q-av-" + i, e.show || e.title, e.art), onTap: { event: "playQ", arg: e.key } };
    if (!edit) return tile;
    return { type: "Row", key: "q-row-" + i, crossAxisAlignment: "center", children: [
      { ...tile, flex: 1 },
      { type: "IconButton", key: "up-" + i, icon: "expand_less", ...tw("Subir", "Move up", "labelText"), onPressed: { event: "up", arg: e.key } },
      { type: "IconButton", key: "down-" + i, icon: "expand_more", ...tw("Bajar", "Move down", "labelText"), onPressed: { event: "down", arg: e.key } },
      { type: "IconButton", key: "rm-" + i, icon: "delete", ...tw("Quitar", "Remove", "labelText"), onPressed: { event: "rm", arg: e.key } },
    ] };
  })];
}

// The latest episodes of the followed shows from the cached feeds, whatever was "seen" (following marks a show seen up to now, so
// newEpisodes() is empty right after a follow): newest first, 4 a show, not in the queue. 24 at most: the state never holds them.
function homeCandidates() {
  const skip = new Set(queueList().map(refOfEp));
  const out = [];
  for (const s of following()) {
    const hit = readJson("feed:" + s.id);
    const list = hit && Array.isArray(hit.data) ? hit.data : [];
    out.push(...list.filter((e) => isEp(e) && !skip.has(refOfEp(e))).sort((a, b) => b.date - a.date).slice(0, 4).map((e) => reduceEp({ ...e, art: e.art || s.art }, s.title)));
  }
  return out.sort((a, b) => b.date - a.date).slice(0, HOME_CAND);
}

// "Nuevos de lo que sigues": 10 at most, 2 a show, the finished ones (Kino's progress) skipped.
async function newFromFollowed() {
  const cand = homeCandidates();
  const done = await Promise.all(cand.map(async (e) => {
    try {
      const p = kino.progress && typeof kino.progress.get === "function" ? await kino.progress.get(idOfEp(e)) : null;
      return !!(p && p.done);
    } catch {
      return false;
    }
  }));
  const per = {};
  return cand.filter((e, i) => !done[i] && (per[e.showId] = (per[e.showId] || 0) + 1) <= 2).slice(0, HOME_MAX);
}

async function followedSection(L) {
  const fol = following();
  if (!fol.length) return [];
  const list = await newFromFollowed();
  const shows = fol.slice(0, HOME_SHOWS).map(slimShow);
  return [
    ...(list.length ? [heading("hTitle", "Nuevos de lo que sigues", "New from shows you follow"), ...epRows("h", list, L, { play: "playH", add: "addH" })] : []),
    heading("fsTitle", "Lo que sigues", "Shows you follow"),
    ...(L.tv ? showList("fs", shows, L) : [{ type: "GridView", key: "fsGrid", columns: { compact: 3, medium: 4, expanded: 6 }, gap: 12, children: shows.map((s, i) => coverCell("fs", s, i)) }]),
  ];
}

// "Para empezar": only while nothing is queued and nothing followed (read from storage at draw time); chips without the Top if it failed.
function startSection(state, L) {
  if (!firstRun()) return [];
  const es = String(kino.lang || "").toLowerCase().startsWith("es");
  const cc = countryName(countryNow(state));
  const top = Array.isArray(state.start) ? state.start.slice(0, START_MAX) : [];
  return [
    heading("startTitle", "Para empezar", "Get started"),
    countryChip(state, "startCountry"),
    ...(top.length ? [
      { type: "Text", key: "startTop", style: "label", bold: true, color: "muted", ...tw(`Lo más escuchado en ${cc}`, `Top in ${cc}`) },
      ...(L.tv ? showList("st", top, L) : [{ type: "GridView", key: "startGrid", columns: { compact: 3, medium: 4, expanded: 6 }, gap: 12, children: top.map((s, i) => coverCell("st", s, i)) }]),
    ] : []),
    { type: "Row", key: "startChips", wrap: true, gap: 8, children: CATS.map((c, i) => ({ type: "Button", key: "cat-" + i, variant: "secondary", ...tw(c[0], c[1], "labelText"), onPressed: press("cat", c[es ? 2 : 3]) })) },
  ];
}

async function queueBody(state, L) {
  if (state.error) return [retryCard()];
  if (!state.home) return [skeletons()];
  return [
    ...(!L.tv && !pinAsked() ? [pinInvite()] : []),
    { type: "Column", key: "head", gap: 4, children: [
      { type: "Text", key: "greeting", style: "caption", color: "muted", ...greeting() },
      { type: "Text", key: "title", style: "h3", bold: true, ...tw("Tu cola de escucha", "Your listening queue") },
    ] },
    await resumeCard(),
    ...(queueList().length || !following().length ? queueSection(state) : []),
    ...(await followedSection(L)),
    ...startSection(state, L),
  ];
}

const NAV = [
  { key: "queue", icon: "list", ...tw("Mi cola", "My queue", "label") },
  { key: "following", icon: "list", ...tw("Siguiendo", "Following", "label") },
  { key: "search", icon: "search", ...tw("Buscar", "Search", "label") },
];

const httpsArt = (a) => (typeof a === "string" && /^https:\/\//i.test(a) ? a : undefined);

// On a TV the episodes (or shows) are Kino title cards in rails of 6 (the D-pad walks them); focusData only where Kino draws it.
function cardRails(prefix, cards, L, offset = 0) {
  const rails = [];
  for (let r = 0; r < cards.length; r += 6) {
    rails.push({ type: "SingleChildScrollView", key: `${prefix}-rail-${offset + r}`, direction: "horizontal", gap: 16, children: cards.slice(r, r + 6).map((c, j) => {
      const item = { ...c.item };
      if (!httpsArt(item.poster)) delete item.poster;
      return { type: "titleCard", key: `${prefix}-card-${offset + r + j}`, size: "medium", item, onTap: c.onTap, ...(c.onLongPress ? { onLongPress: c.onLongPress } : {}),
        ...(L.focus ? { focusData: { ...tw(item.title, item.title, "title"), ...(item.artist ? tw(item.artist, item.artist, "subtitle") : {}) } } : {}) };
    }) });
  }
  return rails;
}

// Episode rows with play and +: `p` is the key prefix, `ev` the events (play, add). Only the rows given are drawn.
function epRows(p, list, L, ev, offset = 0, avatars = true) {
  if (L.tv) {
    return cardRails(p, list.map((e) => ({
      item: { id: idOfEp(e), ref: refOfEp(e), kind: "podcast", title: e.title, ...(e.show ? { artist: e.show } : {}), poster: e.art },
      onTap: { event: ev.play, arg: e.key },
      onLongPress: { event: ev.add, arg: e.key },
    })), L, offset);
  }
  return list.map((e, k) => {
    const i = offset + k;
    const queued = queueHas(e.key);
    return { type: "Row", key: `${p}row-${i}`, crossAxisAlignment: "center", children: [
      { type: "ListTile", key: `${p}-${i}`, flex: 1, title: e.title, subtitle: subOf(e) || undefined, ...(avatars ? { leading: avatar(`${p}av-${i}`, e.show || e.title, e.art) } : {}), onTap: { event: ev.play, arg: e.key } },
      { type: "IconButton", key: `${p}play-${i}`, icon: "play", ...tw("Reproducir", "Play", "labelText"), onPressed: { event: ev.play, arg: e.key } },
      { type: "IconButton", key: `${p}add-${i}`, icon: queued ? "check" : "add", ...(queued ? tw("En tu cola", "In your queue", "labelText") : tw("Agregar a la cola", "Add to queue", "labelText")), onPressed: { event: ev.add, arg: e.key } },
    ] };
  });
}

// A cover with its name, pressed to open the podcast.
function coverCell(prefix, s, i) {
  const art = httpsArt(s.art);
  return { type: "Card", key: `${prefix}-${i}`, variant: "plain", onTap: press("show", s.id), children: [
    art ? { type: "Image", key: `${prefix}-img-${i}`, url: art, aspect: "1:1", alt: s.title.slice(0, 80) } : avatar(`${prefix}-av-${i}`, s.title, undefined, 40),
    { type: "Text", key: `${prefix}-t-${i}`, style: "caption", maxLines: 2, text: s.title },
  ] };
}

// Siguiendo: the followed shows (cover + title, tap opens the page, where Siguiendo unfollows).
function followingBody(L) {
  const title = heading("folTitle", "Siguiendo", "Following");
  const shows = following().slice(0, FOLLOW_MAX).map(slimShow);
  if (!shows.length) return [title, { type: "emptyState", key: "folNone", icon: "search", ...tw("Aún no sigues podcasts", "You don't follow any podcasts yet", "title"), ...tw("Busca uno en Buscar y toca Seguir.", "Find one in Search and tap Follow.") }];
  return [title, ...(L.tv ? showList("fl", shows, L) : [{ type: "GridView", key: "folGrid", columns: { compact: 3, medium: 4, expanded: 6 }, gap: 12, children: shows.map((x, i) => coverCell("fl", x, i)) }])];
}

function showList(prefix, list, L) {
  if (L.tv) return cardRails(prefix, list.map((s) => ({ item: { id: s.id, ref: "pod:" + s.id, kind: "podcast", title: s.title, ...(s.author ? { artist: s.author } : {}), poster: s.art }, onTap: press("show", s.id) })), L);
  return list.map((s, i) => ({ type: "ListTile", key: `${prefix}-${i}`, title: s.title, subtitle: s.author || undefined, leading: avatar(`${prefix}-av-${i}`, s.title, s.art), onTap: press("show", s.id) }));
}

function searchBody(state, L) {
  const r = state.results;
  const out = [
    heading("searchTitle", "Buscar", "Search"),
    { type: "TextField", key: "q", kind: "search", maxLength: 100, ...tw("Nombre del podcast", "Podcast name", "hintText"), onSubmitted: press("search") },
    countryChip(state, "searchCountry"),
  ];
  if (r) {
    if (r.failed) return [...out, { type: "Column", key: "sFailed", gap: 12, crossAxisAlignment: "center", padding: 16, children: [
      { type: "errorState", key: "sFailedState", icon: "warning", ...tw("No pudimos buscar ahora", "We couldn't search right now", "title"), ...tw("Revisa tu conexión e inténtalo otra vez.", "Check your connection and try again.") },
      { type: "ElevatedButton", key: "sFailedRetry", icon: "refresh", ...tw("Reintentar", "Try again", "labelText"), onPressed: press("search", r.q) },
    ] }];
    if (!r.list.length) return [...out, { type: "emptyState", key: "noResults", icon: "search", ...tw("Sin resultados", "No results", "title"), ...tw("Prueba con otro nombre.", "Try another name.") }];
    return [...out,
      ...(r.world ? [{ type: "Text", key: "worldNote", style: "caption", color: "muted", ...tw("No hay en tu país; estos son de todo el mundo.", "None in your country; these are from around the world.") }] : []),
      ...showList("res", r.list, L)];
  }
  const cc = countryName(countryNow(state));
  out.push(heading("topTitle", `Top en ${cc}`, `Top in ${cc}`));
  if (!Array.isArray(state.top)) {
    return [...out, { type: "Column", key: "topLoad", gap: 12, crossAxisAlignment: "center", padding: 16, children: [
      { type: "Text", key: "topLoadText", style: "caption", color: "muted", ...(state.topFailed ? tw("No pudimos cargar el Top ahora.", "We couldn't load the Top right now.") : tw("Carga el Top de tu país.", "Load your country's Top.")) },
      { type: "ElevatedButton", key: "topLoadBtn", icon: "refresh", ...(state.topFailed ? tw("Reintentar", "Try again", "labelText") : tw("Cargar", "Load", "labelText")), onPressed: press("tab", "search") },
    ] }];
  }
  if (L.tv) return [...out, ...showList("top", state.top, L)];
  return [...out, { type: "GridView", key: "topGrid", columns: { compact: 3, medium: 4, expanded: 6 }, gap: 12, children: state.top.map((s, i) => coverCell("top", s, i)) }];
}

function podcastBody(state, L) {
  const s = state.show;
  if (!isShow(s)) return [{ type: "emptyState", key: "podNone", icon: "search", ...tw("No encontramos este podcast", "We couldn't find this podcast", "title") }];
  const on = following().some((x) => x.id === s.id);
  const eps = showEps(s);
  return [
    { type: "Row", key: "podHead", crossAxisAlignment: "center", gap: 16, children: [
      avatar("podArt", s.title, s.art, 48),
      { type: "Column", key: "podInfo", flex: 1, gap: 4, children: [
        { type: "Text", key: "podTitle", style: "h4", bold: true, maxLines: 3, text: s.title },
        ...(s.author ? [{ type: "Text", key: "podAuthor", style: "caption", color: "muted", maxLines: 2, text: s.author }] : []),
      ] },
    ] },
    on
      ? { type: "Button", key: "podFollow", variant: "secondary", icon: "check", ...tw("Siguiendo", "Following", "labelText"), onPressed: { event: "unfollow", arg: s.id } }
      : { type: "ElevatedButton", key: "podFollow", icon: "add", ...tw("Seguir", "Follow", "labelText"), onPressed: press("follow") },
    heading("podEps", "Episodios", "Episodes"),
    ...(eps.length ? epRows("s", eps, L, { play: "playS", add: "addS" }, 0, false) : [{ type: "Text", key: "podNoEps", style: "caption", color: "muted", ...tw(TEXTS.es.noEpisodes, TEXTS.en.noEpisodes) }]),
  ];
}

export async function screen(c) {
  const ctx = c && typeof c === "object" ? c : {};
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : {};
  const L = look(ctx);
  const tab = SCREEN_TABS.includes(state.tab) ? state.tab : "queue";
  const pod = !!ctx.route && ctx.route.name === "podcast";
  const body = pod ? podcastBody(state, L) : tab === "queue" ? await queueBody(state, L) : tab === "following" ? followingBody(L) : searchBody(state, L);
  const pad = L.tv ? 48 : 16;
  const back = { type: "IconButton", key: "back", icon: "arrow_back", ...tw("Atrás", "Back", "labelText"), onPressed: { event: "back" } };
  // Hidden until a press that loads shows it at once (BUSY); every answer of those events hides it again (LOADED).
  const bodyBox = [busyNode(), { type: "Column", key: "body", gap: 12, crossAxisAlignment: "stretch", children: body }];
  const page = { type: "SingleChildScrollView", key: "page", ...(L.tv ? { flex: 1 } : {}), children: [
    { type: "Column", key: "pageBody", gap: 12, crossAxisAlignment: "stretch", padding: { top: L.immersive ? 0 : 8, bottom: 16, start: pad, end: pad }, children: [
      ...(L.immersive ? [{ type: "Spacer", key: "topGap", h: snap(L.top + 8) }] : []),
      ...(pod && L.immersive ? [back] : []),
      ...bodyBox,
    ] },
  ] };
  // The TV: the sections are tabs on top (the D-pad walks them); nothing in the close corner, no bottom bar.
  if (L.tv) return {
    type: "Scaffold",
    body: { type: "Column", key: "tvPage", crossAxisAlignment: "stretch", children: [
      { type: "Row", key: "tvNav", gap: 8, crossAxisAlignment: "center", padding: { top: 8, bottom: 0, start: 48, end: 48 }, children: pod ? [
        back,
        { type: "Text", key: "tvName", style: "h4", maxLines: 1, text: "Kino Podcast" },
      ] : [
        { type: "Text", key: "tvName", style: "h4", maxLines: 1, text: "Kino Podcast" },
        { type: "TabBar", key: "tvTabs", flex: 1, divider: false, value: tab, onChanged: press("tab"), tabs: NAV.map((n) => ({ value: n.key, label: n.label, labelEn: n.labelEn })) },
      ] },
      page,
    ] },
  };
  return {
    type: "Scaffold",
    ...(L.immersive ? { immersive: true } : { appBar: {
      type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false,
      leading: pod ? back : { type: "IconButton", key: "close", icon: "close", ...tw("Cerrar", "Close", "labelText"), onPressed: { go: { close: true } } },
      ...tw("Kino Podcast", "Kino Podcast", "title"),
    } }),
    body: page,
    ...(pod ? {} : { bottomNavigationBar: { type: "NavigationBar", key: "nav", items: NAV, value: tab, onChanged: press("tab") } }),
  };
}
