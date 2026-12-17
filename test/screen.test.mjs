// The screen (screen / screenEvent) -- Mi cola -- built with the kit's own checker over a fake iTunes + RSS network.
// Every tree and answer goes through the kit the way Kino reads it: `dropped` must stay empty.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createKino } from "../sdk/kino-shim.mjs";
import { loadPlugin } from "../sdk/sandbox.mjs";
import { checkScreenTree, checkScreenAnswer, fakeScreenContext, fakeScreenEvent } from "../sdk/screen.mjs";
import { kitScreenCall } from "../sdk/kit-call.mjs";
import { fakePod, root } from "./harness.mjs";

const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const ep = (n, showId = "7", extra = {}) => ({ key: "k" + n, showId, title: "Ep " + n, date: 1000 + n, secs: 600, audio: `https://cdn.example/${n}.mp3`, mime: "audio/mpeg", art: "https://img.example/a.jpg", ...extra });
const rssOf = (n) => `<?xml version="1.0"?><rss version="2.0"><channel><title>S</title><item><title>Nuevo ${n}</title><guid>g${n}</guid><pubDate>Mon, 01 Jan 2029 10:00:00 GMT</pubDate><enclosure url="https://cdn.example/${n}.mp3" type="audio/mpeg" length="1"/></item></channel></rss>`;

async function setup({ config = {}, lang = "es-CO", pod = {}, fetchImpl } = {}) {
  const net = fakePod(pod);
  if (fetchImpl) net.fetchImpl = fetchImpl;
  const { kino, resetBudget } = createKino(manifest, { config, lang, fetchImpl: net.fetchImpl });
  globalThis.kino = kino;
  const { plugin } = await loadPlugin(join(root, "plugin.js"), kino);
  const opts = { allowSeries: true, settings: manifest.settings, apiVersion: manifest.apiVersion };
  const draw = async (over = {}) => checkScreenTree(await plugin.screen(fakeScreenContext(over)), over.lang || "es", undefined, opts);
  const send = async (name, over = {}) => {
    resetBudget(); // Kino gives each call its own 60 fetches
    const answer = await kitScreenCall.run({ press: true, tick: false }, () => plugin.screenEvent(fakeScreenEvent(name, over)));
    return { answer, ...(answer === null ? { dropped: [] } : checkScreenAnswer(answer, "es", opts)) };
  };
  return { send, draw, net, kino, plugin };
}

const find = (n, pred, out = []) => {
  if (!n || typeof n !== "object") return out;
  if (pred(n)) out.push(n);
  for (const v of Object.values(n)) if (v && typeof v === "object") find(v, pred, out);
  return out;
};
const has = (tree, re) => re.test(JSON.stringify(tree));
// nodes the way Kino counts them: every object with a `type`
const count = (n) => (!n || typeof n !== "object" ? 0 : Array.isArray(n) ? n.reduce((s, x) => s + count(x), 0) : (typeof n.type === "string" ? 1 : 0) + Object.values(n).reduce((s, v) => s + count(v), 0));
const state = (patch = {}) => ({ inputs: {}, ui: { hidden: {}, enabled: {}, open: {} }, ...patch });
const IMMERSIVE = { caps: ["immersive"], insets: { top: 37, bottom: 24, left: 0, right: 0 } };

// queue / history through the kino the plugin sees (same storage as the plugin's own module)
const put = (t, key, v) => t.kino.storage.set(key, JSON.stringify(v));

test("before data arrives: skeletons; immersive when Kino can, one merged bar when it cannot", async () => {
  const t = await setup();
  const plain = await t.draw();
  assert.deepEqual(plain.dropped, []);
  assert.ok(find(plain.tree, (n) => n.type === "skeleton").length > 2);
  assert.equal(plain.tree.appBar.mergeWithKinoBar, true);
  assert.ok(!plain.tree.immersive);
  const im = await t.draw(IMMERSIVE);
  assert.deepEqual(im.dropped, []);
  assert.equal(im.tree.immersive, true);
  assert.equal(im.tree.appBar, null);
  assert.ok(has(im.tree, /topGap/));
});

test("open answers a state, LOADED, and draws the queue tab in es and en, phone, immersive and TV", async () => {
  const t = await setup();
  put(t, "q1", [ep(1), ep(2), ep(3)]);
  const opened = await t.send("open");
  assert.deepEqual(opened.dropped, []);
  assert.equal(opened.answer.state.tab, "queue");
  assert.ok(has(opened.answer.ui, /busy/));
  for (const over of [{}, IMMERSIVE, { device: "tv" }]) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, state: state(opened.answer.state) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
    }
  }
  const es = await t.draw({ state: state(opened.answer.state) });
  const en = await t.draw({ lang: "en", state: state(opened.answer.state) });
  for (const w of [/Tu cola de escucha/, /A continuación/, /Editar/, /Mi cola/, /Siguiendo/, /Buscar/, /Empieza tu cola|SIGUE ESCUCHANDO/]) assert.ok(has(es.tree, w), String(w));
  for (const w of [/Your listening queue/, /Up next/, /Edit/, /My queue/, /Following/, /Search/]) assert.ok(has(en.tree, w), String(w));
  assert.equal(find(es.tree, (n) => n.type === "navigationBar" || n.type === "NavigationBar").length >= 1, true);
  assert.ok(has((await t.draw({ device: "tv", state: state(opened.answer.state) })).tree, /"type":"tabs"/));
});

test("the home-screen card comes first, on a phone, once; the TV never gets it", async () => {
  const t = await setup();
  const opened = (await t.send("open")).answer.state;
  const first = await t.draw({ state: state(opened) });
  assert.ok(has(first.tree, /Agrega Kino Podcast a tu pantalla de inicio/));
  assert.ok(has((await t.draw({ lang: "en", state: state(opened) })).tree, /Add Kino Podcast to your home screen/));
  const js = JSON.stringify(first.tree);
  assert.ok(js.indexOf('"key":"pin"') >= 0 && js.indexOf('"key":"pin"') < js.indexOf("Tu cola de escucha"), "pin card first");
  assert.ok(!has((await t.draw({ device: "tv", state: state(opened) })).tree, /pantalla de inicio/));
  const no = await t.send("pinNo", { state: state(opened) });
  assert.deepEqual(no.dropped, []);
  assert.ok(no.answer.state.pinRev);
  assert.ok(!has((await t.draw({ state: state(opened) })).tree, /pantalla de inicio/), "asked once");
  const t2 = await setup();
  const yes = await t2.send("pinYes");
  assert.equal(yes.answer.go.addShortcut, true);
  assert.equal(t2.kino.storage.get("pin1"), "1");
});

test("Sigue escuchando: empty invite without history; with history and with or without progress", async () => {
  const t = await setup();
  const opened = (await t.send("open")).answer.state;
  assert.ok(has((await t.draw({ state: state(opened) })).tree, /Empieza tu cola/));
  put(t, "hist1", [{ ep: ep(5, "7", { show: "Historia" }), at: 1 }]);
  const none = await t.draw({ state: state(opened) });
  assert.deepEqual(none.dropped, []);
  assert.ok(has(none.tree, /SIGUE ESCUCHANDO/) && has(none.tree, /Ep 5/));
  assert.equal(find(none.tree, (n) => n.type === "progress").length, 0, "no bar without a known position");
  await t.kino.progress.set({ id: "7_k5", fraction: 0.5, title: "Ep 5" });
  const some = await t.draw({ state: state(opened) });
  assert.deepEqual(some.dropped, []);
  assert.equal(find(some.tree, (n) => n.type === "progress").length, 1);
  assert.ok(has(some.tree, /Te quedan 5 min/i));
  assert.ok(has((await t.draw({ lang: "en", state: state(opened) })).tree, /5 min left/i));
});

test("resume plays the last one; playQ saves the session and answers go.play kind podcast", async () => {
  const t = await setup();
  put(t, "hist1", [{ ep: ep(5, "7"), at: 1 }]);
  const r = await t.send("resume");
  assert.deepEqual(r.dropped, []);
  assert.equal(r.answer.go.play.ref, "ep:7:k5");
  assert.equal(r.answer.go.play.kind, "podcast");
  assert.match(r.answer.go.play.id, /^[A-Za-z0-9._~-]+$/);
  put(t, "q1", [ep(1), ep(2), ep(3)]);
  const p = await t.send("playQ", { arg: "k2" });
  assert.deepEqual(p.dropped, []);
  assert.equal(p.answer.go.play.ref, "ep:7:k2");
  assert.equal(p.answer.go.play.kind, "podcast");
  assert.match(p.answer.go.play.id, /^[A-Za-z0-9._~-]+$/);
  const s = JSON.parse(t.kino.storage.get("sess1"));
  assert.deepEqual(s.refs, ["ep:7:k2"]);
  assert.deepEqual(s.pending.map((e) => e.key), ["k3"]);
  const gone = await t.send("playQ", { arg: "nope" });
  assert.equal(gone.answer.go, null);
  assert.ok(gone.answer.state.rev, "unknown key: redraw, no play");
});

test("editing the queue: Editar shows up, down and remove; every answer carries a state patch", async () => {
  const t = await setup();
  put(t, "q1", [ep(1), ep(2), ep(3)]);
  const opened = (await t.send("open")).answer.state;
  const normal = await t.draw({ state: state(opened) });
  assert.equal(find(normal.tree, (n) => /^(up|down|rm)-/.test(n.key || "")).length, 0);
  const ed = await t.send("edit", { state: state(opened) });
  assert.deepEqual(ed.dropped, []);
  assert.ok("edit" in ed.answer.state);
  const editing = await t.draw({ state: state({ ...opened, ...ed.answer.state }) });
  assert.deepEqual(editing.dropped, []);
  assert.equal(find(editing.tree, (n) => /^up-/.test(n.key || "")).length, 3);
  assert.ok(has(editing.tree, /Listo/));
  const keys = () => JSON.parse(t.kino.storage.get("q1")).map((e) => e.key);
  const down = await t.send("down", { arg: "k1", state: state(opened) });
  assert.deepEqual(keys(), ["k2", "k1", "k3"]);
  assert.ok(down.answer.state.rev);
  assert.deepEqual(down.dropped, []);
  assert.ok((await t.send("up", { arg: "k3", state: state(opened) })).answer.state.rev);
  assert.deepEqual(keys(), ["k2", "k3", "k1"]);
  assert.ok((await t.send("rm", { arg: "k2", state: state(opened) })).answer.state.rev);
  assert.deepEqual(keys(), ["k3", "k1"]);
});

const follow3 = (t, n = 3) => {
  const fol = Array.from({ length: n }, (_, i) => ({ id: String(20 + i), title: "Show " + i, feedUrl: `https://f.example/${20 + i}.xml` }));
  t.kino.storage.set("fol1", JSON.stringify(fol));
  fol.forEach((f, i) => put(t, "feed:" + f.id, { at: Date.now(), data: Array.from({ length: 4 }, (_, k) => ep(10 * i + k, f.id)) }));
  put(t, "seen1", Object.fromEntries(fol.map((f) => [f.id, 1e12])));
};

test("Nuevos de lo que sigues: follows + empty queue shows the latest of the cached feeds, 2 a show, no Para empezar", async () => {
  const t = await setup();
  follow3(t);
  const opened = (await t.send("open")).answer.state;
  const r = await t.draw({ state: state(opened) });
  assert.deepEqual(r.dropped, []);
  assert.ok(has(r.tree, /Nuevos de lo que sigues/));
  assert.ok(!has(r.tree, /Para empezar/));
  assert.ok(!has(r.tree, /Tu cola está vacía/));
  assert.equal(find(r.tree, (n) => /^hadd-/.test(n.key || "")).length, 6, "2 of each of 3 shows");
  assert.ok(find(r.tree, (n) => /^fs-\d/.test(n.key || "")).length >= 3, "followed shows row");
});

test("Nuevos de lo que sigues: queued and finished episodes are skipped; add queues it and redraws", async () => {
  const t = await setup();
  follow3(t, 1);
  put(t, "q1", [ep(3, "20")]);
  await t.kino.progress.set({ id: "20_k2", fraction: 1, doneAt: 0.95, title: "Ep 2" });
  const opened = (await t.send("open")).answer.state;
  const r = await t.draw({ state: state(opened) });
  assert.deepEqual(r.dropped, []);
  const adds = find(r.tree, (n) => /^hadd-/.test(n.key || ""));
  assert.deepEqual(adds.map((n) => n.onTap.event.arg), ["k1", "k0"]);
  const a = await t.send("addH", { arg: "k1", state: state(opened) });
  assert.deepEqual(a.dropped, []);
  assert.ok(a.answer.state.rev);
  assert.deepEqual(JSON.parse(t.kino.storage.get("q1")).map((e) => e.key), ["k3", "k1"]);
});

test("Nuevos de lo que sigues: 20 follows stay far under 600 nodes, phone and TV; no follows + no queue keeps Para empezar", async () => {
  const t = await setup();
  follow3(t, 20);
  const opened = (await t.send("open")).answer.state;
  for (const over of [{}, { device: "tv" }]) {
    const r = await t.draw({ ...over, state: state(opened) });
    assert.deepEqual(r.dropped, []);
    assert.ok(count(r.tree) < 400, "nodes: " + count(r.tree));
  }
  const fresh = await setup({ pod: { top: [] } });
  const o2 = (await fresh.send("open")).answer.state;
  const r2 = await fresh.draw({ state: state(o2) });
  assert.ok(has(r2.tree, /Para empezar/));
  assert.ok(!has(r2.tree, /Nuevos de lo que sigues/));
});

test("open with 100 followed: 6 feeds at most, rotating, none repeated, nothing asked of iTunes (Review Focus 3)", async () => {
  const feeds = {};
  const fol = Array.from({ length: 100 }, (_, i) => ({ id: String(1000 + i), title: "S" + i, feedUrl: `https://h${i}.example/feed.xml` }));
  fol.forEach((s, i) => (feeds[s.feedUrl] = rssOf(i)));
  const t = await setup({ pod: { feeds } });
  t.kino.storage.set("fol1", JSON.stringify(fol));
  const seen = [];
  for (let n = 0; n < 8; n++) {
    const before = t.net.asked.length;
    const r = await t.send("open");
    assert.deepEqual(r.dropped, []);
    const got = t.net.asked.slice(before);
    assert.ok(got.length <= 6 && got.length > 0, `open ${n}: ${got.length} feeds, rot1=${t.kino.storage.get("rot1")}`);
    assert.ok(got.length <= 60);
    assert.ok(got.every((u) => /^https:\/\/h\d+\.example\/feed\.xml$/.test(u)), "feeds only");
    seen.push(...got);
  }
  assert.ok(!t.net.asked.some((u) => u.includes("itunes") || u.includes("mzstatic") || u.includes("marketingtools")));
  assert.equal(new Set(seen).size, seen.length, "nothing repeats while rotating");
  assert.ok(seen.length === 48);
  // fresh caches are skipped
  const before = t.net.asked.length;
  await t.send("open");
  assert.ok(t.net.asked.length - before <= 6);
});

test("a full queue of 200-char titles with 100 followed stays under 64 KB and 600 nodes, bar visible (Review Focus 5)", async () => {
  const t = await setup();
  const long = (n) => "T".repeat(190) + n;
  put(t, "q1", Array.from({ length: 50 }, (_, i) => ep(i + 1, "7", { title: long(i), show: "P".repeat(200) })));
  put(t, "fol1", Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1), title: "S" + i })));
  put(t, "hist1", [{ ep: ep(99, "7", { title: long(99) }), at: 1 }]);
  put(t, "feed:3", { at: Date.now(), data: Array.from({ length: 30 }, (_, i) => ep(200 + i, "3", { title: long(i) })) });
  t.kino.storage.set("fol1", JSON.stringify([{ id: "3", title: "Tres" }]));
  put(t, "seen1", { 3: 0 });
  const opened = (await t.send("open")).answer.state;
  assert.ok(JSON.stringify(opened).length < 64 * 1024);
  for (const over of [{}, IMMERSIVE, { device: "tv" }]) {
    for (const edit of [false, true]) {
      const r = await t.draw({ ...over, state: state({ ...opened, edit }) });
      assert.deepEqual(r.dropped, []);
      assert.ok(count(r.tree) < 600, `${count(r.tree)} nodes`);
      assert.ok(over.device === "tv" ? has(r.tree, /"type":"tabs"/) : has(r.tree, /"type":"navigationBar"/));
    }
  }
});

test("an open that cannot read fails kindly with Reintentar, es and en; retry repeats the open", async () => {
  const t = await setup();
  const bad = await t.send("open", { state: state({ tab: "queue", error: true }) });
  assert.deepEqual(bad.dropped, []);
  for (const lang of ["es", "en"]) {
    const r = await t.draw({ lang, state: state({ tab: "queue", error: true }) });
    assert.deepEqual(r.dropped, []);
    assert.ok(has(r.tree, lang === "es" ? /Reintentar/ : /Try again/));
  }
  const again = await t.send("retry", { state: state({ tab: "queue", error: true }) });
  assert.deepEqual(again.dropped, []);
  assert.ok(!again.answer.state.error);
});

test("tab switches keep the bottom bar; the other tabs draw something until Task 7", async () => {
  const t = await setup();
  for (const tab of ["following", "search", "queue"]) {
    const r = await t.send("tab", { value: tab }); // the bars send `value`, the buttons `arg`
    assert.deepEqual(r.dropped, []);
    assert.equal(r.answer.state.tab, tab);
    const d = await t.draw({ state: state({ tab }) });
    assert.deepEqual(d.dropped, []);
    assert.ok(has(d.tree, /"type":"navigationBar"/));
  }
  assert.equal((await t.send("tab", { arg: "zzz" })).answer.state, null);
  assert.equal((await t.send("tab", { value: "zzz" })).answer.state, null);
  assert.equal((await t.send("tab", { arg: "following" })).answer.state.tab, "following");
});

test("open against hung hosts ends well under Kino's 20 s and still draws the queue; the untried feeds come next", async () => {
  // never answers; only the call's own timeout (the kit aborts through `signal`) ends it
  const hung = (url, init = {}) => new Promise((_, rej) => init.signal && init.signal.addEventListener("abort", () => rej(new TypeError("aborted"))));
  const t = await setup({ fetchImpl: hung });
  const fol = Array.from({ length: 12 }, (_, i) => ({ id: String(2000 + i), title: "S" + i, feedUrl: `https://h${i}.example/feed.xml` }));
  t.kino.storage.set("fol1", JSON.stringify(fol));
  put(t, "q1", [ep(1)]);
  const t0 = Date.now();
  const r = await t.send("open");
  assert.ok(Date.now() - t0 < 15000, "took " + (Date.now() - t0));
  assert.deepEqual(r.dropped, []);
  const rot = Number(t.kino.storage.get("rot1"));
  assert.ok(rot > 0 && rot < 12, "rot1 only past what was tried: " + rot);
  assert.ok(has((await t.draw({ state: state(r.answer.state) })).tree, /Ep 1/));
});

test("a row plays its own episode even when the queue changed under the drawing", async () => {
  const t = await setup();
  put(t, "q1", [ep(1), ep(2), ep(3)]);
  const opened = (await t.send("open")).answer.state;
  const drawn = await t.draw({ state: state(opened) });
  const rowB = find(drawn.tree, (n) => n.key === "q-1")[0];
  const arg = rowB.onTap.event.arg;
  put(t, "q1", [ep(2), ep(3)]); // A finished and left
  const r = await t.send("playQ", { arg });
  assert.equal(r.answer.go.play.ref, "ep:7:k2");
});

test("upNext goes on with the rest of Mi cola after the session's pending runs out", async () => {
  const t = await setup();
  const q = Array.from({ length: 50 }, (_, i) => ep(i + 1));
  put(t, "q1", q);
  await t.send("playQ", { arg: "k1" });
  const s = JSON.parse(t.kino.storage.get("sess1"));
  assert.ok(s.pending.length < 49, "the session holds only a few");
  let cur = "ep:7:k1";
  const got = [];
  for (let n = 0; n < 10; n++) {
    const r = await t.plugin.upNext({ current: { ref: cur } });
    if (!r.tracks.length) break;
    got.push(...r.tracks.map((x) => x.ref));
    cur = got[got.length - 1];
  }
  assert.deepEqual(got, q.slice(1).map((e) => "ep:7:" + e.key));
});

// ---- Task 7: Nuevos, Buscar, ficha del podcast y TV ----

const DAY = 86400000;
const TABLET = { size: { widthClass: "medium", heightClass: "medium", orientation: "landscape" } };
const FOCUS = { device: "tv", caps: ["focusDetails"] };
const DEVICES = [{}, TABLET, { device: "tv" }, FOCUS];
const raw = (id, extra = {}) => ({ collectionId: Number(id), collectionName: "Show " + id, artistName: "Autor " + id, artworkUrl100: `https://is1.mzstatic.com/${id}/100x100bb.jpg`, ...extra });
const topRaw = (id) => ({ id: String(id), name: "Top " + id, artistName: "Autor " + id, artworkUrl100: `https://is1.mzstatic.com/${id}/100x100bb.jpg` });
const seedNew = (t, n = 4) => {
  t.kino.storage.set("fol1", JSON.stringify([{ id: "9", title: "Nueve", feedUrl: "https://f.example/9.xml" }]));
  put(t, "seen1", { 9: 0 });
  const now = Date.now();
  put(t, "feed:9", { at: now, data: Array.from({ length: n }, (_, i) => ep(300 + i, "9", { date: now - (i === 0 ? 1000 : i === 1 ? DAY + 1000 : (i + 3) * DAY), show: "Nueve" })) });
};

test("Siguiendo: the followed shows as covers (TV: rails), tap opens the show; none followed draws an empty state pointing to Buscar", async () => {
  const t = await setup();
  seedNew(t);
  const opened = (await t.send("open")).answer.state;
  for (const over of DEVICES) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, state: state({ ...opened, tab: "following" }) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.ok(has(r.tree, /Nueve/) && has(r.tree, lang === "es" ? /Siguiendo/ : /Following/));
      assert.ok(!has(r.tree, /Recientes|Nuevos/));
    }
  }
  const fresh = await setup();
  for (const lang of ["es", "en"]) {
    const r = await fresh.draw({ lang, state: state({ tab: "following", home: { at: 1 } }) });
    assert.deepEqual(r.dropped, []);
    assert.ok(find(r.tree, (n) => n.type === "emptyState" || n.type === "empty-state").length >= 1);
    assert.ok(has(r.tree, lang === "es" ? /Buscar/ : /Search/));
  }
});

test("Buscar: the tab loads the Top of the country as a grid of covers; tapping one pushes the podcast route", async () => {
  const t = await setup({ pod: { top: [1, 2, 3].map(topRaw), lookup: [raw(2, { feedUrl: "https://f.example/2.xml" })], feeds: { "https://f.example/2.xml": rssOf(2) } } });
  const tab = await t.send("tab", { arg: "search" });
  assert.deepEqual(tab.dropped, []);
  assert.equal(tab.answer.state.tab, "search");
  assert.equal(tab.answer.state.top.length, 3);
  assert.ok(JSON.stringify(tab.answer.state).length < 64 * 1024);
  assert.ok(t.net.asked.some((u) => u.includes("/co/podcasts/top/25")), "the country of es-CO");
  for (const over of DEVICES) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, state: state(tab.answer.state) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.ok(find(r.tree, (n) => n.type === "textInput").length === 1);
      assert.ok(has(r.tree, /Top 2/));
    }
  }
  assert.ok(find((await t.draw({ state: state(tab.answer.state) })).tree, (n) => n.type === "grid").length >= 1);
  const asked = t.net.asked.length;
  const open = await t.send("show", { arg: "2", state: state(tab.answer.state) });
  assert.deepEqual(open.dropped, []);
  assert.equal(open.answer.route.push, "podcast");
  assert.deepEqual(open.answer.route.params, { id: "2" });
  assert.equal(open.answer.state.show.id, "2");
  assert.equal(open.answer.state.show.feedUrl, "https://f.example/2.xml", "the lookup ran once, on opening");
  assert.equal(t.net.asked.slice(asked).filter((u) => u.includes("/lookup")).length, 1);
  assert.ok(JSON.stringify(open.answer.state).length < 64 * 1024);
  assert.ok(!has(open.answer, /"https:\/\/[^"]*"[^]*"https:\/\/f.example\/2.xml".*"https:\/\/f.example\/2.xml"/));
});

test("Buscar: the search uses the country, then the whole world when it finds nothing; the answer is small", async () => {
  const t = await setup({ pod: { search: [raw(5), raw(6)] } });
  const r = await t.send("search", { arg: "algo" });
  assert.deepEqual(r.dropped, []);
  assert.equal(r.answer.state.results.list.length, 2);
  assert.ok(/country=CO/.test(t.net.asked.find((u) => u.includes("/search"))));
  const none = await setup({ pod: { search: [] } });
  const empty = await none.send("search", { value: "nada" });
  assert.deepEqual(empty.dropped, []);
  assert.equal(empty.answer.state.results.list.length, 0);
  const searches = none.net.asked.filter((u) => u.includes("/search"));
  assert.equal(searches.length, 2);
  assert.ok(/country=CO/.test(searches[0]) && !/country=/.test(searches[1]), "the second one is worldwide");
  const world = await setup({ fetchImpl: undefined, pod: { search: [] } });
  // results of a worldwide search say so
  const w = await world.send("search", { arg: "x" });
  for (const lang of ["es", "en"]) assert.deepEqual((await world.draw({ lang, state: state(w.answer.state) })).dropped, []);
  for (const over of DEVICES) {
    const d = await t.draw({ ...over, state: state({ ...r.answer.state, tab: "search" }) });
    assert.deepEqual(d.dropped, []);
    assert.ok(has(d.tree, /Show 5/));
  }
  const blank = await t.send("search", { arg: "   " });
  assert.equal(blank.answer.state.results, false, "an empty submit clears the results: the Top comes back");
  const bad = await setup({ pod: { fail: { "itunes.apple.com": 403 } } });
  const failed = await bad.send("search", { arg: "x" });
  assert.deepEqual(failed.dropped, []);
  assert.ok(failed.answer.state.results.failed);
  assert.ok(has((await bad.draw({ state: state({ ...failed.answer.state, tab: "search" }) })).tree, /Reintentar/));
});

test("the podcast route: cover, author, Seguir or Siguiendo, episodes with play and +; follow and unfollow redraw", async () => {
  const feeds = { "https://f.example/7.xml": `<?xml version="1.0"?><rss version="2.0"><channel><title>S</title>${[1, 2, 3].map((n) => `<item><title>Cap ${n}</title><guid>g${n}</guid><pubDate>Mon, 0${n} Jan 2029 10:00:00 GMT</pubDate><enclosure url="https://cdn.example/${n}.mp3" type="audio/mpeg" length="1"/></item>`).join("")}</channel></rss>` };
  const t = await setup({ pod: { search: [raw(7, { feedUrl: "https://f.example/7.xml" })], feeds } });
  const found = (await t.send("search", { arg: "siete" })).answer.state;
  const open = await t.send("show", { arg: "7", state: state(found) });
  assert.deepEqual(open.dropped, []);
  assert.equal(open.answer.route.push, "podcast");
  assert.equal(t.net.asked.filter((u) => u.includes("/lookup")).length, 0, "a search result already has its feed");
  const st = state({ ...found, ...open.answer.state });
  const route = { name: "podcast", params: { id: "7" } };
  for (const over of DEVICES) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, route, state: st });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.ok(has(r.tree, /Show 7/) && has(r.tree, /Autor 7/) && has(r.tree, /Cap 3/));
      assert.ok(has(r.tree, lang === "es" ? /Seguir/ : /Follow/));
      assert.ok(has(r.tree, /"route":\{"pop":true\}|"name":"back"/), "a way back");
    }
  }
  const phone = await t.draw({ route, state: st });
  assert.equal(find(phone.tree, (n) => /^splay-/.test(n.key || "")).length, 3);
  assert.equal(find(phone.tree, (n) => /^sadd-/.test(n.key || "")).length, 3);
  const f = await t.send("follow", { state: st, route });
  assert.deepEqual(f.dropped, []);
  assert.ok(f.answer.state.rev);
  assert.deepEqual(JSON.parse(t.kino.storage.get("fol1")).map((s) => s.id), ["7"]);
  const st2 = state({ ...st, ...f.answer.state });
  const on = await t.draw({ route, state: st2 });
  assert.ok(has(on.tree, /Siguiendo/));
  assert.ok(has((await t.draw({ lang: "en", route, state: st2 })).tree, /Following/));
  const u = await t.send("unfollow", { arg: "7", state: st2, route });
  assert.deepEqual(u.dropped, []);
  assert.ok(u.answer.state.rev !== st2.rev);
  assert.deepEqual(JSON.parse(t.kino.storage.get("fol1")), []);
  const p = await t.send("playS", { arg: JSON.parse(JSON.stringify(phone.tree)) && find(phone.tree, (n) => /^splay-/.test(n.key || ""))[0].onTap.event.arg, state: st, route });
  assert.deepEqual(p.dropped, []);
  assert.match(p.answer.go.play.id, /^[A-Za-z0-9._~-]+$/);
  assert.equal(p.answer.go.play.kind, "podcast");
  const a = await t.send("addS", { arg: find(phone.tree, (n) => /^sadd-/.test(n.key || ""))[0].onTap.event.arg, state: st, route });
  assert.ok(a.answer.state.rev);
  assert.equal(JSON.parse(t.kino.storage.get("q1")).length, 1);
  const back = await t.send("back", { state: st, route });
  assert.deepEqual(back.dropped, []);
  assert.equal(back.answer.route.pop, true);
});

test("following a Top show without feedUrl looks it up first; a show without episodes still draws", async () => {
  const t = await setup({ pod: { top: [topRaw(4)], lookup: [raw(4, { feedUrl: "https://f.example/4.xml" })] } });
  const tab = (await t.send("tab", { arg: "search" })).answer.state;
  const top = { ...tab.top[0] };
  assert.ok(!top.feedUrl);
  const f = await t.send("follow", { state: state({ ...tab, show: top }) });
  assert.deepEqual(f.dropped, []);
  assert.equal(JSON.parse(t.kino.storage.get("fol1"))[0].feedUrl, "https://f.example/4.xml");
  const route = { name: "podcast", params: { id: "4" } };
  for (const over of DEVICES) assert.deepEqual((await t.draw({ ...over, route, state: state({ ...tab, show: top }) })).dropped, []);
  assert.deepEqual((await t.draw({ route, state: state() })).dropped, [], "a route without its show");
});

test("following a Top show whose lookup fails saves nothing and says so; a followed show without a feed gains it on opening", async () => {
  const t = await setup({ pod: { top: [topRaw(4)], fail: { "itunes.apple.com": 500 } } });
  const tab = (await t.send("tab", { arg: "search" })).answer.state;
  const f = await t.send("follow", { state: state({ ...tab, show: { ...tab.top[0] } }) });
  assert.deepEqual(f.dropped, []);
  assert.ok(f.answer.toast, "a toast");
  assert.equal(t.kino.storage.get("fol1"), null);
  const ok = await setup({ pod: { top: [topRaw(4)], lookup: [raw(4, { feedUrl: "https://f.example/4.xml" })] } });
  put(ok, "fol1", [{ id: "4", title: "Top 4" }]);
  await ok.send("show", { arg: "4", state: state() });
  assert.equal(JSON.parse(ok.kino.storage.get("fol1"))[0].feedUrl, "https://f.example/4.xml");
});

test("worst case: 200-char titles, 100 followed, 60 new, a 30-episode show, 25 results and a Top stay under 600 nodes and 64 KB (Review Focus 5)", async () => {
  const t = await setup();
  const long = (n) => "T".repeat(190) + n;
  const now = Date.now();
  const fol = Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1), title: long(i).slice(0, 80), author: "A".repeat(40), feedUrl: `https://f.example/${i}.xml` }));
  put(t, "fol1", fol);
  put(t, "seen1", Object.fromEntries(fol.map((s) => [s.id, 0])));
  for (let i = 0; i < 4; i++) put(t, "feed:" + (i + 1), { at: now, data: Array.from({ length: 30 }, (_, j) => ep(1000 * i + j, String(i + 1), { title: long(j).slice(0, 150), show: long(i).slice(0, 80), date: now - (i * 30 + j) * 3600000 })) });
  put(t, "q1", Array.from({ length: 50 }, (_, i) => ep(i + 1, "7", { title: long(i), show: "P".repeat(200) })));
  const show = { id: "1", title: long(1), author: "A".repeat(200), art: "https://img.example/a.jpg", feedUrl: "https://f.example/0.xml" };
  const list = Array.from({ length: 25 }, (_, i) => ({ id: String(500 + i), title: long(i), author: "A".repeat(200), art: "https://img.example/" + i + ".jpg" }));
  const base = { tab: "following", home: { at: 1 }, show, results: { q: "x", list }, top: list };
  assert.ok(JSON.stringify(base).length < 64 * 1024);
  const route = { name: "podcast", params: { id: "1" } };
  for (const over of DEVICES) {
    for (const tab of ["queue", "following", "search"]) {
      for (const results of [true, false]) {
        const r = await t.draw({ ...over, state: state({ ...base, tab, ...(results ? {} : { results: undefined }) }) });
        assert.deepEqual(r.dropped, [], `${tab} ${JSON.stringify(over)}`);
        assert.ok(count(r.tree) < 600, `${tab} ${JSON.stringify(over)}: ${count(r.tree)} nodes`);
        assert.ok(over.device === "tv" ? has(r.tree, /"type":"tabs"/) : has(r.tree, /"type":"navigationBar"/));
      }
    }
    const r = await t.draw({ ...over, route, state: state(base) });
    assert.deepEqual(r.dropped, []);
    assert.ok(count(r.tree) < 600, `route ${count(r.tree)}`);
  }
  const answer = await t.send("search", { arg: "x" });
  assert.ok(JSON.stringify(answer.answer).length < 64 * 1024);
});

test("first run: «Para empezar» with 9 covers and the chips; a cover opens the podcast, a chip searches in Buscar", async () => {
  const t = await setup({ pod: { top: Array.from({ length: 12 }, (_, i) => topRaw(i + 1)), search: [raw(77)] } });
  const opened = await t.send("open");
  assert.deepEqual(opened.dropped, []);
  assert.equal(opened.answer.state.start.length, 9);
  assert.ok(!t.net.asked.some((u) => u.includes("itunes.apple.com")), "open never asks the iTunes search API");
  for (const over of [{}, IMMERSIVE, { device: "tv" }]) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, state: state(opened.answer.state) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.ok(count(r.tree) < 600);
      assert.ok(has(r.tree, lang === "es" ? /Para empezar/ : /Get started/));
      assert.ok(has(r.tree, lang === "es" ? /Sociedad y cultura/ : /Society & culture/));
      assert.equal(find(r.tree, (n) => /^(st-\d+|st-card-\d+)$/.test(n.key || "")).length, 9, `${JSON.stringify(over)} covers`);
    }
  }
  const shown = await t.send("show", { arg: "3", state: state(opened.answer.state) });
  assert.deepEqual(shown.dropped, []);
  assert.equal(shown.answer.route.push, "podcast");
  assert.equal(shown.answer.route.params.id, "3");
  const cat = await t.send("cat", { arg: "noticias", state: state(opened.answer.state) });
  assert.deepEqual(cat.dropped, []);
  assert.equal(cat.answer.state.tab, "search");
  assert.equal(cat.answer.state.results.list.length, 1);
  assert.ok(t.net.asked.some((u) => u.includes("itunes.apple.com") && u.includes("noticias")));
});

test("«Para empezar» goes away with a follow or a queued episode; a failing Top leaves the chips only", async () => {
  const s = (t) => state({ tab: "queue", home: { at: 1 }, start: [{ id: "1", title: "Top 1" }] });
  const a = await setup({ pod: { top: [topRaw(1)] } });
  put(a, "fol1", [{ id: "9", title: "Seguido", feedUrl: "https://f.example/9.xml" }]);
  assert.ok(!has((await a.draw({ state: s() })).tree, /Para empezar/));
  const b = await setup({ pod: { top: [topRaw(1)] } });
  put(b, "q1", [ep(1)]);
  assert.ok(!has((await b.draw({ state: s() })).tree, /Para empezar/));
  const c = await setup({ pod: { fail: { "rss.marketingtools.apple.com": 500 } } });
  const opened = await c.send("open");
  assert.deepEqual(opened.dropped, []);
  assert.ok(!opened.answer.state.start && !opened.answer.state.error);
  const r = await c.draw({ state: state(opened.answer.state) });
  assert.deepEqual(r.dropped, []);
  assert.ok(has(r.tree, /Para empezar/) && has(r.tree, /Noticias/) && !has(r.tree, /No pudimos/));
});

test("country chip: visible in Buscar and «Para empezar»; choosing saves config, reloads the Top and re-runs the search; Automático restores; menus hold <= 8", async () => {
  const t = await setup({ pod: { top: [1, 2, 3].map(topRaw), search: [raw(5)] } });
  const opened = await t.send("open");
  const tab = await t.send("tab", { arg: "search", state: state(opened.answer.state) });
  for (const over of DEVICES) for (const lang of ["es", "en"]) {
    for (const s of [opened.answer.state, { ...tab.answer.state, tab: "search" }]) {
      const r = await t.draw({ ...over, lang, state: state(s) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.ok(has(r.tree, /Colombia/));
    }
  }
  const seen = new Set();
  let arg = "";
  for (let i = 0; i < 40 && arg !== null; i++) {
    const m = await t.send("country", { arg, state: state(tab.answer.state) });
    assert.deepEqual(m.dropped, []);
    const items = m.answer.menu.items;
    assert.ok(items.length <= 8);
    for (const it of items) seen.add(it.onTap.event.arg);
    const more = items.find((it) => /^more/.test(it.onTap.event.arg));
    arg = more ? more.onTap.event.arg : null;
  }
  assert.equal([...seen].filter((x) => !/^more|^auto$/.test(x)).length, 175);
  assert.ok(seen.has("auto"));
  const s1 = { ...tab.answer.state, tab: "search" };
  const before = t.net.asked.length;
  const mx = await t.send("country", { arg: "MX", state: state({ ...s1, results: { q: "x", list: [], failed: false } }) });
  assert.deepEqual(mx.dropped, []);
  assert.deepEqual(mx.answer.config, { country: "MX" });
  assert.equal(mx.answer.state.cc, "MX");
  const asked = t.net.asked.slice(before);
  assert.ok(asked.some((u) => u.includes("/mx/podcasts/top/25")));
  assert.ok(asked.some((u) => /country=MX/.test(u) && u.includes("/search")));
  assert.ok(has((await t.draw({ state: state({ ...s1, ...mx.answer.state }) })).tree, /México/));
  const auto = await t.send("country", { arg: "auto", state: state({ ...s1, cc: "MX" }) });
  assert.deepEqual(auto.answer.config, { country: "auto" });
  assert.equal(auto.answer.state.cc, "CO");
  const bad = await t.send("country", { arg: "ZZ", state: state(s1) });
  assert.ok(!bad.answer.config && !bad.answer.state);
});

test("country past the setting's options: kept in storage with the setting on auto, used next time; Automático forgets it", async () => {
  const t = await setup({ pod: { top: [1, 2, 3].map(topRaw), search: [raw(5)] } });
  const opened = await t.send("open");
  const s1 = { ...(await t.send("tab", { arg: "search", state: state(opened.answer.state) })).answer.state, tab: "search" };
  const jp = await t.send("country", { arg: "JP", state: state(s1) });
  assert.deepEqual(jp.dropped, []);
  assert.deepEqual(jp.answer.config, { country: "auto" }, "the select does not list JP");
  assert.equal(jp.answer.state.cc, "JP");
  assert.equal(t.kino.storage.get("cc1"), "JP");
  assert.ok(t.net.asked.some((u) => u.includes("/jp/podcasts/top/25")));
  assert.ok(has((await t.draw({ state: state({ ...s1, ...jp.answer.state }) })).tree, /Japón/));
  assert.ok(has((await t.draw({ state: state({ tab: "search" }) })).tree, /Japón/), "a fresh state reads the stored country");
  const mx = await t.send("country", { arg: "MX", state: state(s1) });
  assert.deepEqual(mx.answer.config, { country: "MX" });
  assert.equal(t.kino.storage.get("cc1") ?? null, null, "a setting country clears the stored one");
  await t.send("country", { arg: "JP", state: state(s1) });
  const auto = await t.send("country", { arg: "auto", state: state(s1) });
  assert.equal(auto.answer.state.cc, "CO");
  assert.equal(t.kino.storage.get("cc1") ?? null, null);
});
