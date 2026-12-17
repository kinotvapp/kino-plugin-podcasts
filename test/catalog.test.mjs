import test from "node:test";
import assert from "node:assert/strict";
import { fakePod, checked, plugin, rejection } from "./harness.mjs";

const FEED = "https://feeds.example/a.xml";
const RAW = [{ collectionId: 7, collectionName: "Radio Ambulante", artistName: "NPR", feedUrl: FEED, artworkUrl600: "https://is1.mzstatic.com/a/600x600bb.jpg" }];
const TOP = [{ id: "10", name: "Top uno", artistName: "A", artworkUrl100: "https://is1.mzstatic.com/t/100x100bb.png" }, { id: "11", name: "Top dos", artistName: "B", artworkUrl100: "https://is1.mzstatic.com/u/100x100bb.png" }];
const item = (n, guid, type, extra = "") => `<item><title>Ep ${n}</title><guid>${guid}</guid><pubDate>Mon, ${10 + n} Nov 2025 08:00:00 GMT</pubDate><enclosure url="https://cdn.example/${guid}.mp3" type="${type}"/>${extra}</item>`;
const XML = `<rss xmlns:itunes="x"><channel><title>RA</title>${item(1, "g1", "audio/mpeg", "<itunes:duration>3600</itunes:duration>")}${item(2, "g2", "audio/x-m4a")}${item(3, "g3", "audio/aac", '<itunes:image href="https://img.example/e3.jpg"/>')}</channel></rss>`;
const net = () => fakePod({ search: RAW, lookup: RAW, top: TOP, feeds: { [FEED]: XML } });

test("search: items are podcasts; worldwide when the country has none", async () => {
  const f = net();
  const out = await checked("search", ["ambulante"], { fetchImpl: f.fetchImpl, config: { country: "CO" } });
  const items = out.items || out;
  assert.deepEqual(items.map((i) => [i.ref, i.kind, i.title, i.artist, i.poster]), [["pod:7", "podcast", "Radio Ambulante", "NPR", "https://is1.mzstatic.com/a/600x600bb.jpg"]]);
  assert.equal(new URL(f.asked[0]).searchParams.get("country"), "CO");
  const asked = [];
  const p = await plugin({ fetchImpl: (u, i) => (asked.push(String(u)), new URL(u).searchParams.has("country") ? new Response(JSON.stringify({ results: [] })) : f.fetchImpl(u, i)) });
  const r = await p.search({ q: "zzz" });
  assert.equal(r.items.length, 1);
  assert.equal(asked.length, 2);
  assert.equal(new URL(asked[1]).searchParams.has("country"), false);
});

test("home: Top en <país>, no queue row while the queue is empty", async () => {
  const out = await checked("home", [], { fetchImpl: net().fetchImpl, config: { country: "CO" } });
  const rows = out.rows || out;
  assert.deepEqual(rows.map((r) => [r.title, r.ref, r.items.length]), [["Top en Colombia", "top:CO", 2]]);
});

test("browse: top:<cc> and q:<text>; anything else is not_found", async () => {
  const f = net();
  const top = await checked("browse", ["top:MX"], { fetchImpl: f.fetchImpl });
  assert.deepEqual((top.items || top).map((i) => i.ref), ["pod:10", "pod:11"]);
  const q = await checked("browse", ["q:ambulante"], { fetchImpl: f.fetchImpl });
  assert.deepEqual((q.items || q).map((i) => i.ref), ["pod:7"]);
  const p = await plugin({ fetchImpl: f.fetchImpl });
  assert.equal((await rejection(p.browse("nope"))).code, "not_found");
});

test("episodes: lookup then feed, stable (season, number) from the date, refs and stills", async () => {
  const out = await checked("episodes", ["pod:7"], { fetchImpl: net().fetchImpl });
  assert.equal(out.series.title, "Radio Ambulante");
  assert.deepEqual(out.episodes.map((e) => [e.season, e.number, e.title, e.still, e.runtimeMinutes]), [
    [25, 3170, "Ep 3", "https://img.example/e3.jpg", 0],
    [25, 3160, "Ep 2", "https://is1.mzstatic.com/a/600x600bb.jpg", 0],
    [25, 3150, "Ep 1", "https://is1.mzstatic.com/a/600x600bb.jpg", 60],
  ]);
  for (const e of out.episodes) assert.match(e.ref, /^ep:7:[A-Za-z0-9_-]+$/);
  const p = await plugin({ fetchImpl: net().fetchImpl });
  assert.equal((await rejection(p.episodes("pod:abc"))).code, "not_found");
});

test("resolve: url and normalized mime; not_found for an unknown or malformed ref", async () => {
  const f = net();
  const list = (await checked("episodes", ["pod:7"], { fetchImpl: f.fetchImpl })).episodes;
  const got = [];
  for (const e of list) got.push(await checked("resolve", [e.ref], { fetchImpl: f.fetchImpl }));
  assert.deepEqual(got.map((s) => [s.url, s.mime]), [["https://cdn.example/g3.mp3", "audio/aac"], ["https://cdn.example/g2.mp3", "audio/mp4"], ["https://cdn.example/g1.mp3", "audio/mpeg"]]);
  const p = await plugin({ fetchImpl: f.fetchImpl });
  assert.equal((await rejection(p.resolve("ep:7:nope"))).code, "not_found");
  assert.equal((await rejection(p.resolve("ep:7:../x"))).code, "not_found");
});

const nums = async (xml) => {
  const f = fakePod({ lookup: RAW, feeds: { [FEED]: xml } });
  return (await checked("episodes", ["pod:7"], { fetchImpl: f.fetchImpl })).episodes.map((e) => [e.title, e.season, e.number]);
};
const feedOf = (...items) => `<rss xmlns:itunes="x"><channel><title>RA</title>${items.join("")}</channel></rss>`;

test("episode numbers are stable: a newer episode changes nobody's (season, number); itunes numbers win; the same day differs", async () => {
  const before = await nums(feedOf(item(2, "g2", "audio/mpeg"), item(1, "g1", "audio/mpeg")));
  const after = await nums(feedOf(item(5, "g5", "audio/mpeg"), item(2, "g2", "audio/mpeg"), item(1, "g1", "audio/mpeg")));
  for (const row of before) assert.deepEqual(after.find((r) => r[0] === row[0]), row);
  assert.equal(new Set(after.map((r) => r[1] + "x" + r[2])).size, 3);
  const pub = (n, extra) => `<item><title>T${n}</title><guid>h${n}</guid><pubDate>Mon, 10 Nov 2025 0${n}:00:00 GMT</pubDate><enclosure url="https://cdn.example/h${n}.mp3" type="audio/mpeg"/>${extra || ""}</item>`;
  const day = await nums(feedOf(pub(1), pub(2), pub(3)));
  assert.equal(new Set(day.map((r) => r[2])).size, 3, "same-day episodes differ");
  const it = await nums(feedOf(pub(1, "<itunes:episode>12</itunes:episode><itunes:season>3</itunes:season>"), pub(2, "<itunes:episode>7</itunes:episode>"), pub(3, "<itunes:episodeType>full</itunes:episodeType>")));
  assert.deepEqual(it.filter((r) => r[0] !== "T3").sort(), [["T1", 3, 12], ["T2", 1, 7]]);
  const undated = await nums(feedOf('<item><title>U</title><guid>u1</guid><enclosure url="https://cdn.example/u.mp3" type="audio/mpeg"/></item>'));
  assert.equal(undated[0][1], 1); // season 0 reaches the app as 1 (its seasons start at 1)
  assert.ok(undated[0][2] >= 1 && undated[0][2] <= 99999);
});

test("search: a movie, series or music search never reaches iTunes", async () => {
  const f = net();
  const p = await plugin({ fetchImpl: f.fetchImpl });
  for (const type of ["movie", "series", "music"]) assert.deepEqual(await p.search({ q: "x", type }), { items: [] });
  assert.equal(f.asked.length, 0);
  assert.equal((await p.search({ q: "x", type: "podcast" })).items.length, 1);
});

test("home: a Top that fails still answers Mi cola", async () => {
  const p = await plugin({ fetchImpl: fakePod({ fail: { "rss.marketingtools.apple.com": 500 } }).fetchImpl });
  p.queueAdd({ key: "k1", showId: "7", title: "Ep", date: 1, audio: "https://cdn.example/1.mp3" }, "Show");
  assert.deepEqual((await p.home()).map((r) => r.id), ["queue"]);
});

test("resolve: Mi cola, then a followed show's feed, before any iTunes lookup", async () => {
  const f = net();
  const p = await plugin({ fetchImpl: f.fetchImpl });
  const key = p.keyOf("g2");
  p.queueAdd({ key, showId: "7", title: "Ep", date: 1, audio: "https://cdn.example/queued.mp3" });
  assert.equal((await p.resolve(`ep:7:${key}`)).url, "https://cdn.example/queued.mp3");
  assert.equal(f.asked.length, 0);
  p.follow({ id: "7", title: "RA", feedUrl: FEED });
  assert.equal((await p.resolve(`ep:7:${p.keyOf("g1")}`)).url, "https://cdn.example/g1.mp3");
  assert.ok(!f.asked.some((u) => u.includes("/lookup")));
});
