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

test("episodes: lookup then feed, newest has the highest number, refs and stills", async () => {
  const out = await checked("episodes", ["pod:7"], { fetchImpl: net().fetchImpl });
  assert.equal(out.series.title, "Radio Ambulante");
  assert.deepEqual(out.episodes.map((e) => [e.number, e.title, e.still, e.runtimeMinutes]), [
    [3, "Ep 3", "https://img.example/e3.jpg", 0],
    [2, "Ep 2", "https://is1.mzstatic.com/a/600x600bb.jpg", 0],
    [1, "Ep 1", "https://is1.mzstatic.com/a/600x600bb.jpg", 60],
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
