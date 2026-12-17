import test from "node:test";
import assert from "node:assert/strict";
import { fakePod, plugin, rejection } from "./harness.mjs";

const RAW = [
  { collectionId: 1, collectionName: "Radio Ambulante", artistName: "NPR", feedUrl: "http://feeds.example/a.xml", artworkUrl600: "https://is1.mzstatic.com/a/600x600bb.jpg", artworkUrl100: "https://is1.mzstatic.com/a/100x100bb.jpg", primaryGenreName: "News", trackCount: 9 },
  { collectionId: 2, collectionName: "Sin600", artistName: "X", feedUrl: "https://f.example/b.xml", artworkUrl100: "https://is1.mzstatic.com/b/100x100bb.jpg" },
  { collectionId: 3, artistName: "sin titulo" },
  { collectionName: "sin id" },
];
const TOP = [{ id: "10", name: "Top uno", artistName: "A", artworkUrl100: "https://is1.mzstatic.com/t/100x100bb.png", url: "https://podcasts.apple.com/x", genres: [{ name: "Comedy" }] }, { id: "11" }];

test("search maps shows, drops broken, forces https, upscales art", async () => {
  const f = fakePod({ search: RAW });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  const seen = [];
  globalThis.kino = { ...p.kino, fetch: (u, o) => (seen.push(o && o.timeoutMs), p.kino.fetch(u, o)) };
  const shows = await p.searchShows("  radio ambulante ", { cc: "CO" });
  assert.deepEqual(shows.map((s) => s.id), ["1", "2"]);
  assert.equal(shows[0].feedUrl, "https://feeds.example/a.xml");
  assert.equal(shows[0].art, "https://is1.mzstatic.com/a/600x600bb.jpg");
  assert.equal(shows[0].genre, "News");
  assert.equal(shows[1].art, "https://is1.mzstatic.com/b/600x600bb.jpg");
  const u = new URL(f.asked[0]);
  assert.equal(u.searchParams.get("term"), "radio ambulante");
  assert.equal(u.searchParams.get("country"), "CO");
  assert.equal(u.searchParams.get("media"), "podcast");
  assert.deepEqual(seen, [8000]);
  assert.deepEqual(await p.searchShows("   ", { cc: "CO" }), []);
  assert.equal(f.asked.length, 1);
});

test("search is cached 6 h, then refreshed", async () => {
  const f = fakePod({ search: RAW });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  await p.searchShows("a", { cc: "US" });
  await p.searchShows("a", { cc: "US" });
  assert.equal(f.asked.length, 1);
  const realNow = Date.now;
  Date.now = () => realNow() + 7 * 3600 * 1000;
  try {
    await p.searchShows("a", { cc: "US" });
  } finally {
    Date.now = realNow;
  }
  assert.equal(f.asked.length, 2);
});

test("lookup returns a show or null; top uses the new host and has no feedUrl", async () => {
  const f = fakePod({ lookup: [RAW[0]], top: TOP });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  assert.equal((await p.lookupShow("1")).feedUrl, "https://feeds.example/a.xml");
  assert.ok(f.asked[0].includes("/lookup?id=1"));
  const top = await p.topShows("CO");
  assert.deepEqual(top.map((s) => s.id), ["10"]);
  assert.equal(top[0].feedUrl, undefined);
  assert.equal(top[0].art, "https://is1.mzstatic.com/t/600x600bb.png");
  assert.equal(top[0].genre, "Comedy");
  assert.equal(f.asked[1], "https://rss.marketingtools.apple.com/api/v2/co/podcasts/top/25/podcasts.json");
  const empty = await plugin({ fetchImpl: fakePod({ lookup: [] }).fetchImpl });
  assert.equal(await empty.lookupShow("9"), null);
});

test("403 serves the stale cache; without cache it throws a sentence with no domain", async () => {
  const ok = fakePod({ top: TOP });
  const down = fakePod({ fail: { "rss.marketingtools.apple.com": 403 } });
  let net = ok;
  const p = await plugin({ fetchImpl: (u, o) => net.fetchImpl(u, o) });
  await p.topShows("US");
  const realNow = Date.now;
  Date.now = () => realNow() + 7 * 3600 * 1000;
  try {
    net = down;
    const stale = await p.topShows("US");
    assert.deepEqual(stale.map((s) => s.id), ["10"]);
    assert.equal(down.asked.length, 1); // no automatic retry
  } finally {
    Date.now = realNow;
  }
  for (const fail of [403, "network"]) {
    const q = await plugin({ fetchImpl: fakePod({ fail: { "itunes.apple.com": fail } }).fetchImpl });
    const e = await rejection(q.searchShows("x", { cc: "US" }));
    assert.equal(e.code, "unavailable");
    assert.ok(e.userMessage && !/apple|itunes|\.com/i.test(e.userMessage), e.userMessage);
  }
});

test("countryOf: setting wins, else the language region, else US", async () => {
  const p = await plugin({});
  const cfg = (v) => ({ get: () => v });
  assert.equal(p.countryOf(cfg("mx"), "es-CO"), "MX");
  assert.equal(p.countryOf(cfg("auto"), "es-CO"), "CO");
  assert.equal(p.countryOf(cfg("auto"), "en"), "US");
  assert.equal(p.countryOf(undefined, "pt_BR"), "BR");
});

const cacheOf = (p, prefix) => p.kino.storage.keys().filter((k) => k.startsWith(prefix));

test("caches are bounded per family, drop the oldest, and store no raw iTunes JSON", async () => {
  const raw = { ...RAW[0], collectionViewUrl: "https://podcasts.apple.com/raw" };
  const f = fakePod({ search: [raw], lookup: [raw] });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  let t0 = 1_000_000;
  const realNow = Date.now;
  Date.now = () => (t0 += 1000);
  try {
    for (let i = 0; i < 12; i++) await p.searchShows("term" + i, { cc: "US" });
    for (let i = 1; i <= 45; i++) await p.lookupShow(String(i));
  } finally {
    Date.now = realNow;
  }
  assert.equal(cacheOf(p, "it1:").length, 8);
  assert.equal(cacheOf(p, "lk1:").length, 40);
  const stored = cacheOf(p, "it1:").map((k) => p.kino.storage.get(k)).join("");
  assert.ok(!stored.includes("collectionViewUrl"));
  assert.ok(!p.kino.storage.get("lk1:45").includes("collectionViewUrl"));
  assert.equal(p.kino.storage.get("lk1:1"), null); // the oldest went
  assert.ok(p.kino.storage.get("lk1:45"));
});

test("too_large evicts the oldest cache first and never user data", async () => {
  const p = await plugin({});
  p.safeSet("q1", "[1]");
  p.safeSet("feed:new", JSON.stringify({ at: 5000, data: [] }));
  p.safeSet("it1:old", JSON.stringify({ at: 1000, data: [] }));
  p.safeSet("top1:junk", "not json");
  const real = p.kino.storage.set;
  const store = p.kino.storage;
  let full = true;
  const orig = store.set.bind(store);
  const removed = [];
  globalThis.kino = { ...p.kino, storage: { ...store, set: (k, v, o) => { if (k === "big" && full) { const e = new Error("full"); e.code = "too_large"; throw e; } return orig(k, v, o); }, remove: (k) => { removed.push(k); store.remove(k); if (removed.length === 2) full = false; } } };
  void real;
  assert.equal(p.safeSet("big", "x"), true);
  assert.deepEqual(removed, ["top1:junk", "it1:old"]);
  assert.equal(store.get("q1"), "[1]");
  assert.ok(store.get("feed:new"));
});
