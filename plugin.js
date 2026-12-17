// @ts-check
/// <reference path="./kino.d.ts" />
// Kino plugin: Kino Podcast -- podcasts from the open Apple Podcasts directory and their RSS feeds (apiVersion 35).
// Read it top to bottom:
//   0. storage (safeSet)   1. iTunes client (search, lookup, top; cached)   2. texts   3. RSS reader (RSS 2.0 and Atom)
//   4. catalog (search, home, browse, episodes, resolve)   5. follows (fol1, seen1)   6. memory (queue, history, progress)
//   7. queue (upNext)   8. screen
// Declared hosts: itunes.apple.com, rss.marketingtools.apple.com, rss.applemarketingtools.com and *.mzstatic.com; feeds go
// through fetchHosts "any". Skeleton: every export answers empty until its task fills it in.

const VERSION = "1.0.0"; // the manifest's version, sent in the User-Agent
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
    return kino.storage
      .keys()
      .filter((k) => (prefix ? k.startsWith(prefix) : CACHE_RE.test(k)))
      .map((k) => [k, (readJson(k) || {}).at || 0])
      .sort((x, y) => x[1] - y[1])
      .map(([k]) => k);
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

// The country for the directory: the setting, else the region of the app's language, else US.
function countryOf(config, lang) {
  const set = String(config && config.get ? config.get("country") || "auto" : "auto");
  if (set !== "auto") return set.toUpperCase();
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
async function feedOf(show) {
  const key = "feed:" + String(show && show.id);
  const hit = readJson(key);
  if (hit && Date.now() - hit.at < THIRTY_MIN) return hit.data;
  const url = https(show && show.feedUrl);
  if (url.startsWith("https://")) {
    try {
      const r = await kino.fetch(url, { headers: { "User-Agent": "KinoPodcast/" + VERSION }, maxBytes: 400000, timeoutMs: TIMEOUT_MS });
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

const COUNTRY_NAMES = {
  CO: ["Colombia", "Colombia"], MX: ["México", "Mexico"], AR: ["Argentina", "Argentina"], ES: ["España", "Spain"], CL: ["Chile", "Chile"],
  PE: ["Perú", "Peru"], VE: ["Venezuela", "Venezuela"], EC: ["Ecuador", "Ecuador"], US: ["Estados Unidos", "United States"], BR: ["Brasil", "Brazil"],
};
const countryName = (cc) => (COUNTRY_NAMES[cc] || [cc, cc])[String(kino.lang || "").toLowerCase().startsWith("es") ? 0 : 1];

function itemOf(show) {
  const item = { id: show.id, ref: "pod:" + show.id, kind: "podcast", title: show.title };
  if (show.author) item.artist = show.author;
  if (show.art) item.poster = show.art;
  return item;
}

// Task 5 fills this with Mi cola's shows.
const queueItems = () => [];

export async function search(query) {
  const q = String((query && query.q) || "").trim();
  if (!q) return { items: [] };
  let shows = await searchShows(q, { cc: countryOf(kino.config, kino.lang) });
  if (!shows.length) shows = await searchShows(q, { cc: "" });
  return { items: shows.map(itemOf) };
}

export async function home() {
  const cc = countryOf(kino.config, kino.lang);
  const rows = [];
  const mine = queueItems();
  if (mine.length) rows.push({ id: "queue", title: t("rowQueue"), items: mine });
  const top = await topShows(cc);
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

export async function episodes(ref) {
  const m = /^pod:(\d{1,20})$/.exec(String(ref || ""));
  if (!m) throw kino.error("not_found", "not a podcast ref: " + String(ref).slice(0, 80));
  const { show, list } = await episodesOf(m[1]);
  if (!list.length) throw kino.error("not_found", "no episodes in " + m[1], { userMessage: t("noEpisodes") });
  const series = { title: show.title };
  if (show.art) series.poster = show.art;
  return {
    series,
    // Newest first, numbered oldest first: the newest has the highest number (as Zeno FM does).
    episodes: list.map((e, i) => {
      const ep = { season: 1, number: list.length - i, ref: `ep:${show.id}:${e.key}`, title: e.title.slice(0, 200) };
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
  const { list } = await episodesOf(m[1]);
  const ep = list.find((e) => e.key === m[2]);
  if (!ep) throw kino.error("not_found", "episode not found", { userMessage: t("noAudio") });
  const stream = { url: ep.audio };
  const mime = mimeOf(ep.mime);
  if (mime) stream.mime = mime;
  return stream;
}

export { parseFeed, feedOf, keyOf, searchShows, lookupShow, topShows, countryOf, safeSet, readJson, TEXTS, t };

export async function upNext(_ctx) {
  return { tracks: [] };
}

export async function playerEvent(_event) {}

export async function screenEvent(_ev) {
  return {};
}

export async function screen(_ctx) {
  return { type: "Text", key: "title", text: "Kino Podcast" };
}
