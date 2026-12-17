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
  for (const w of [/Tu cola de escucha/, /A continuación/, /Editar/, /Mi cola/, /Nuevos/, /Buscar/, /Empieza tu cola|SIGUE ESCUCHANDO/]) assert.ok(has(es.tree, w), String(w));
  for (const w of [/Your listening queue/, /Up next/, /Edit/, /My queue/, /New/, /Search/]) assert.ok(has(en.tree, w), String(w));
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

test("Para agregar: up to 6 new episodes not in the queue, each with +; add queues it", async () => {
  const t = await setup();
  t.kino.storage.set("fol1", JSON.stringify([{ id: "9", title: "Nueve", feedUrl: "https://f.example/9.xml" }]));
  put(t, "seen1", { 9: 0 });
  put(t, "feed:9", { at: Date.now(), data: Array.from({ length: 9 }, (_, i) => ep(100 + i, "9")) });
  put(t, "q1", [ep(100, "9")]);
  const opened = (await t.send("open")).answer.state;
  const r = await t.draw({ state: state(opened) });
  assert.deepEqual(r.dropped, []);
  assert.equal(find(r.tree, (n) => /^add-/.test(n.key || "")).length, 6);
  assert.ok(has(r.tree, /Para agregar/));
  const a = await t.send("add", { arg: "k101", state: state(opened) });
  assert.deepEqual(a.dropped, []);
  assert.ok(a.answer.state.rev);
  assert.deepEqual(JSON.parse(t.kino.storage.get("q1")).map((e) => e.key), ["k100", "k101"]);
});

test("open with 100 followed: 12 feeds at most, rotating, none repeated, nothing asked of iTunes (Review Focus 3)", async () => {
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
    assert.ok(got.length <= 12 && got.length > 0, `open ${n}: ${got.length} feeds, rot1=${t.kino.storage.get("rot1")}`);
    assert.ok(got.length <= 60);
    assert.ok(got.every((u) => /^https:\/\/h\d+\.example\/feed\.xml$/.test(u)), "feeds only");
    seen.push(...got);
  }
  assert.ok(!t.net.asked.some((u) => u.includes("itunes") || u.includes("mzstatic") || u.includes("marketingtools")));
  assert.equal(new Set(seen).size, seen.length, "nothing repeats while rotating");
  assert.ok(seen.length === 96);
  // fresh caches are skipped
  const before = t.net.asked.length;
  await t.send("open");
  assert.ok(t.net.asked.length - before <= 12);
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
  for (const tab of ["new", "search", "queue"]) {
    const r = await t.send("tab", { arg: tab });
    assert.deepEqual(r.dropped, []);
    assert.equal(r.answer.state.tab, tab);
    const d = await t.draw({ state: state({ tab }) });
    assert.deepEqual(d.dropped, []);
    assert.ok(has(d.tree, /"type":"navigationBar"/));
  }
  assert.equal((await t.send("tab", { arg: "zzz" })).answer.state, null);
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
