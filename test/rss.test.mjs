import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakePod, plugin, root } from "./harness.mjs";
import { join } from "node:path";

const fx = (name) => readFileSync(join(root, "test", "feeds", name), "utf8");
const FEED = "https://feeds.example/a.xml";

test("RSS 2.0: itunes tags, CDATA, entities, durations, https, no-enclosure dropped", async () => {
  const p = await plugin({});
  const r = p.parseFeed(fx("rss-itunes.xml"), "7");
  assert.equal(r.title, "Radio Ambulante & Amigos");
  assert.equal(r.art, "https://img.example/channel.jpg");
  assert.deepEqual(r.episodes.map((e) => e.title), ["Episodio 3: \"Ñandú\" <en vivo>", "Episodio 2 & All \"in\"", "Episodio 1 (segundos)", "Fecha rara y duración vacía"]);
  const [e3, e2, e1, weird] = r.episodes;
  assert.equal(e3.audio, "https://cdn.example/ep3.mp3?a=1&b=2");
  assert.equal(e3.mime, "audio/mpeg");
  assert.equal(e3.secs, 3723);
  assert.equal(e3.art, "https://img.example/ep3.jpg");
  assert.equal(e3.showId, "7");
  assert.equal(e3.date, Date.UTC(2025, 10, 10, 8));
  assert.equal(e2.secs, 2730);
  assert.equal(e2.mime, "audio/mp4");
  assert.equal(e1.secs, 3600);
  assert.equal(weird.secs, undefined);
  assert.equal(weird.date, 0);
  for (const e of r.episodes) assert.match(e.key, /^[A-Za-z0-9_-]+$/);
  assert.equal(new Set(r.episodes.map((e) => e.key)).size, 4);
});

test("Atom: enclosure links, published/updated, logo", async () => {
  const p = await plugin({});
  const r = p.parseFeed(fx("atom.xml"), "8");
  assert.equal(r.title, "Un Atom");
  assert.equal(r.art, "https://img.example/atom-logo.png");
  assert.deepEqual(r.episodes.map((e) => [e.title, e.audio, e.mime]), [
    ["Entrada B", "https://cdn.example/b.mp3", "audio/mpeg"],
    ["Entrada A", "https://cdn.example/a.ogg", "audio/ogg"],
  ]);
  assert.equal(r.episodes[1].date, Date.UTC(2025, 9, 1, 10));
});

test("broken feeds never throw", async () => {
  const p = await plugin({});
  for (const bad of [fx("broken.xml"), "", "not xml", null, undefined, "<rss><item>", "<item><enclosure/></item>"]) {
    assert.deepEqual(p.parseFeed(bad, "1").episodes, []);
  }
});

test("keyOf is short, stable and url-safe", async () => {
  const p = await plugin({});
  assert.equal(p.keyOf("abc"), p.keyOf("abc"));
  assert.notEqual(p.keyOf("abc"), p.keyOf("abd"));
  assert.match(p.keyOf("https://x.example/a?b=ñ&c"), /^[A-Za-z0-9_-]{4,24}$/);
  assert.equal(p.keyOf("abc"), "7aigaz19afvph"); // pinned: the key must not change between versions
});

const item = (n, extra = "") => `<item><title>E${n}</title><guid>g${n}</guid><pubDate>${new Date(Date.UTC(2025, 0, n)).toUTCString()}</pubDate>${extra}<enclosure url="https://c.example/${n}.mp3" type="audio/mpeg"/></item>`;
const head = '<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>';

test("feedOf: truncated keeps complete items; none complete skips the feed", async () => {
  const body = head + item(1) + item(2, `<description>${"x".repeat(450000)}</description>`) + "</channel></rss>";
  const f = fakePod({ feeds: { [FEED]: body } });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  const seen = [];
  globalThis.kino = { ...p.kino, fetch: (u, o) => (seen.push([o.maxBytes, o.timeoutMs]), p.kino.fetch(u, o)) };
  const eps = await p.feedOf({ id: "1", feedUrl: FEED });
  assert.deepEqual(eps.map((e) => e.title), ["E1"]);
  assert.deepEqual(seen, [[400000, 8000]]);

  const none = head + item(3, `<description>${"x".repeat(450000)}</description>`) + "</channel></rss>";
  const f2 = fakePod({ feeds: { [FEED]: none } });
  const p2 = await plugin({ fetchImpl: f2.fetchImpl });
  assert.deepEqual(await p2.feedOf({ id: "2", feedUrl: FEED }), []);
});

test("feedOf: keeps the newest 30, cached 30 min, stale copy on failure", async () => {
  let body = head + Array.from({ length: 40 }, (_, i) => item(i + 1)).join("") + "</channel></rss>";
  const f = fakePod({ feeds: { [FEED]: body } });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  const show = { id: "1", feedUrl: FEED };
  const a = await p.feedOf(show);
  assert.equal(a.length, 30);
  assert.equal(a[0].title, "E40");
  await p.feedOf(show);
  assert.equal(f.asked.length, 1);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 29 * 60000;
    await p.feedOf(show);
    assert.equal(f.asked.length, 1);
    Date.now = () => realNow() + 31 * 60000;
    await p.feedOf(show);
    assert.equal(f.asked.length, 2);
  } finally {
    Date.now = realNow;
  }
});

test("feedOf: http feed goes https; http-only or missing feed gives []", async () => {
  const f = fakePod({ feeds: { [FEED]: head + item(1) + "</channel></rss>" } });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  assert.equal((await p.feedOf({ id: "1", feedUrl: "http://feeds.example/a.xml" })).length, 1);
  assert.deepEqual(f.asked, [FEED]);
  assert.deepEqual(await p.feedOf({ id: "2", feedUrl: "http://old.example/b.xml" }), []);
  assert.deepEqual(await p.feedOf({ id: "3" }), []);
});

test("feedOf: enclosure http upgraded; a failing feed keeps the stale copy", async () => {
  let up = true;
  const xml = head + item(1).replace("https://c.example/1.mp3", "http://c.example/1.mp3") + "</channel></rss>";
  const fetchImpl = async (url, init) => (up ? new Response(xml, { status: 200 }) : new Response("x", { status: 503 }));
  const p = await plugin({ fetchImpl });
  const show = { id: "1", feedUrl: FEED };
  assert.equal((await p.feedOf(show))[0].audio, "https://c.example/1.mp3");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 40 * 60000;
    up = false;
    assert.equal((await p.feedOf(show)).length, 1);
  } finally {
    Date.now = realNow;
  }
});
