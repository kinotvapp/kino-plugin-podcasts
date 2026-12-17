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

// The caches give way first when storage is full; the queue, follows, history and the session never do. The cache keys are
// listed as they are written (feed:<id>, top1:<cc>, it1:<hash> are prefixes).
function cacheKeys() {
  try {
    return kino.storage.keys().filter((k) => /^(feed:|top1:|it1:)/.test(k));
  } catch {
    return [];
  }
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
async function cached(key, url) {
  const hit = readJson(key);
  if (hit && Date.now() - hit.at < SIX_HOURS) return hit.data;
  try {
    const r = await kino.fetch(url, { headers: { "User-Agent": "KinoPodcast/" + VERSION }, timeoutMs: TIMEOUT_MS });
    if (r.ok) {
      const data = await r.json();
      safeSet(key, JSON.stringify({ at: Date.now(), data }));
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
  const country = String(cc || "US").toUpperCase();
  const url = ITUNES + "search?media=podcast&entity=podcast&term=" + encodeURIComponent(term) + "&country=" + encodeURIComponent(country);
  return showsOf((await cached("it1:" + hashOf(term.toLowerCase() + "|" + country), url)).results);
}

async function lookupShow(id) {
  const key = String(id || "").trim();
  if (!/^\d+$/.test(key)) return null;
  return showsOf((await cached("it1:" + hashOf("id|" + key), ITUNES + "lookup?id=" + key)).results)[0] || null;
}

async function topShows(cc) {
  const country = String(cc || "US").toUpperCase();
  const url = "https://rss.marketingtools.apple.com/api/v2/" + country.toLowerCase() + "/podcasts/top/25/podcasts.json";
  const shows = showsOf(((await cached("top1:" + country, url)).feed || {}).results);
  return shows.map(({ feedUrl: _drop, ...rest }) => rest);
}

// ---- 2. texts -------------------------------------------------------------------------------------------------

// Every text the person reads, in Spanish and English. An error's sentence names no domain. kino.lang is the person's
// language ("es-CO"); anything that is not Spanish reads English.
const TEXTS = {
  es: {
    unavailable: "No pudimos cargar los podcasts ahora. Intenta de nuevo en un momento.",
  },
  en: {
    unavailable: "We couldn't load the podcasts right now. Try again in a moment.",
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

export { searchShows, lookupShow, topShows, countryOf, safeSet, readJson, TEXTS, t };

export async function search(_query) {
  return { items: [] };
}

export async function home() {
  return { rows: [] };
}

export async function browse(_ref, _cursor) {
  return { items: [] };
}

export async function episodes(_ref) {
  return { episodes: [] };
}

export async function resolve(_ref) {
  throw Object.assign(new Error("not_found"), { code: "not_found" });
}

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
