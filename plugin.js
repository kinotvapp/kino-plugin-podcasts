// @ts-check
/// <reference path="./kino.d.ts" />
// Kino plugin: Kino Podcast -- podcasts from the open Apple Podcasts directory and their RSS feeds (apiVersion 35).
// Read it top to bottom:
//   0. storage (safeSet)   1. iTunes client (search, lookup, top; cached)   2. texts   3. RSS reader (RSS 2.0 and Atom)
//   4. catalog (search, home, browse, episodes, resolve)   5. follows (fol1, seen1)   6. memory (queue, history, progress)
//   7. queue (upNext)   8. screen
// Declared hosts: itunes.apple.com, rss.marketingtools.apple.com, rss.applemarketingtools.com and *.mzstatic.com; feeds go
// through fetchHosts "any". Skeleton: every export answers empty until its task fills it in.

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
