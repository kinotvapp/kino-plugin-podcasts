import { test } from "node:test";
import assert from "node:assert/strict";
import { plugin } from "./harness.mjs";
import { ep } from "./memory.test.mjs";

const R = (n, showId = "7") => `ep:${showId}:k${n}`;
const feed = (p, id, data) => p.kino.storage.set("feed:" + id, JSON.stringify({ at: Date.now(), data }));
const ask = async (p, current) => {
  p.queue.seed({ current });
  return p.queue.askUpNext(p);
};
const noNet = async () => assert.fail("upNext must not use the network");

async function followed(opts = {}) {
  const p = await plugin({ fetchImpl: noNet, ...opts });
  p.follow({ id: "7", title: "Siete" });
  p.kino.storage.set("seen1", JSON.stringify({ 7: 0 }));
  feed(p, "7", [ep(30), ep(20), ep(10)]);
  return p;
}

test("a list delivers its rest, then new episodes of what is followed", async () => {
  const p = await followed();
  p.startSession({ kind: "list", refs: [R(1)], pending: [{ ...ep(2), show: "Siete" }, ep(3)], at: 1 });
  let r = await ask(p, R(1));
  assert.deepEqual(r.tracks.map((x) => x.ref), [R(2), R(3)]);
  assert.equal(r.tracks[0].artist, "Siete");
  assert.equal(r.tracks[0].runtimeMinutes, 10);
  r = await ask(p, R(3));
  assert.equal(r.answer, "tracks");
  assert.deepEqual(r.tracks.map((x) => x.ref), [R(30), R(20), R(10)]);
  assert.equal(p.readSession().kind, "list");
});

test("new episodes skip the heard and the queued", async () => {
  const p = await followed();
  p.recordPlayed(ep(30));
  p.queueAdd(ep(20));
  const r = await ask(p, R(1));
  assert.deepEqual(r.tracks.map((x) => x.ref), [R(10)]);
});

test("with autoplay off it stops", async () => {
  const p = await followed({ config: { autoplay: false } });
  assert.equal((await ask(p, R(1))).answer, "empty");
  p.startSession({ kind: "list", refs: [R(1)], pending: [], at: 1 });
  assert.equal((await ask(p, R(1))).answer, "empty");
});

test("a foreign ref never brings the old list back", async () => {
  const p = await followed();
  p.startSession({ kind: "list", refs: [R(90)], pending: [ep(91)], at: 1 });
  const r = await ask(p, R(1));
  assert.ok(r.tracks.every((x) => x.ref !== R(91)));
  assert.deepEqual(p.readSession().pending, []);
  assert.equal(p.readSession().refs[0], R(1));
});

test("queue permission revoked: nothing asked, no errors", async () => {
  const p = await followed({ queueRevoked: true });
  p.queue.seed({ current: R(1) });
  assert.equal((await p.queue.askUpNext(p)).answer, "notAsked");
});

test("an answer never passes 50", async () => {
  const p = await followed();
  p.startSession({ kind: "list", refs: [R(1)], pending: Array.from({ length: 80 }, (_, i) => ep(i + 2)), at: 1 });
  const out = await p.upNext({ current: { ref: R(1) } });
  assert.equal(out.tracks.length, 30); // the session keeps 30 pending at most
  assert.equal(p.readSession().pending.length, 0);
  feed(p, "7", Array.from({ length: 30 }, (_, i) => ep(100 + i)));
  p.follow({ id: "8", title: "Ocho" });
  p.kino.storage.set("seen1", JSON.stringify({ 7: 0, 8: 0 }));
  feed(p, "8", Array.from({ length: 30 }, (_, i) => ep(200 + i, "8")));
  assert.equal((await p.upNext({ current: { ref: R(999) } })).tracks.length, 50);
});

test("upNext never throws", async () => {
  const p = await plugin({ fetchImpl: noNet });
  assert.deepEqual(await p.upNext({ current: { ref: R(1) } }), { tracks: [] });
  assert.deepEqual(await p.upNext({ current: null }), { tracks: [] });
  assert.deepEqual(await p.upNext(), { tracks: [] });
  p.kino.storage.set("sess1", "{broken");
  assert.deepEqual(await p.upNext({ current: { ref: R(1) } }), { tracks: [] });
});

const ev = (ref) => ({ type: "trackChanged", track: { queueId: "q", ref, title: "T" }, index: 0 });

test("trackChanged records the episode and takes the previous one off Mi cola", async () => {
  const p = await plugin();
  for (const i of [1, 2, 3]) p.queueAdd(ep(i));
  p.queue.seed({ current: R(1) });
  assert.equal(await p.playerEvent(ev(R(1))), null);
  assert.deepEqual(p.queueList().map((e) => e.key), ["k1", "k2", "k3"]);
  p.queue.seed({ current: R(2), history: [R(1)] }); // Kino moved on: k1 is the last of its history
  await p.playerEvent(ev(R(2)));
  assert.deepEqual(p.queueList().map((e) => e.key), ["k2", "k3"]);
  await p.playerEvent(ev(R(2)));
  assert.deepEqual(p.queueList().map((e) => e.key), ["k2", "k3"]);
  assert.deepEqual(p.historyList().map((h) => h.ep.key), ["k2", "k1"]);
  assert.equal(await p.playerEvent(ev("track:other/x.mp3")), null);
  assert.equal(await p.playerEvent({ type: "queueChanged" }), null);
  assert.equal(await p.playerEvent(null), null);
});

test("a fresh start never drops the last episode played from Mi cola", async () => {
  const p = await plugin();
  for (const i of [1, 2, 3]) p.queueAdd(ep(i));
  p.queue.seed({ current: R(1) });
  await p.playerEvent(ev(R(1))); // A played a minute...
  p.queue.seed({ current: R(3) }); // ...then a new queue starts at C: empty history
  await p.playerEvent(ev(R(3)));
  assert.deepEqual(p.queueList().map((e) => e.key), ["k1", "k2", "k3"]);
  const bare = await plugin(); // no Kino queue to read: nothing leaves
  bare.queueAdd(ep(1));
  await bare.playerEvent(ev(R(1)));
  await bare.playerEvent(ev(R(2)));
  assert.ok(bare.queueHas("k1"));
});

test("progress is set only with a position; from 95% the episode leaves Mi cola", async () => {
  const p = await plugin();
  p.queueAdd(ep(1), "Siete");
  await p.playerEvent({ type: "queueChanged" }, { headless: true, ref: R(1) });
  assert.deepEqual(await p.kino.progress.list(), []);
  await p.playerEvent({ type: "queueChanged" }, { ref: R(1), positionMs: 30000, durationMs: 100000 });
  const card = await p.kino.progress.get("7_k1");
  assert.deepEqual([card.fraction, card.title, card.label, card.resume], [0.3, "Ep 1", "Siete", { ref: R(1) }]);
  await p.playerEvent({ type: "x" }, { ref: R(1), positionMs: 92000, durationMs: 100000 });
  assert.equal((await p.kino.progress.get("7_k1")).done, false, "doneAt 0.95: the bar stays at 92 %");
  assert.ok(p.queueHas("k1"));
  await p.playerEvent({ type: "queueChanged" }, { ref: R(1), positionMs: 96000, durationMs: 100000 });
  assert.ok(!p.queueHas("k1"));
  assert.equal(await p.playerEvent({ type: "x" }, { ref: R(1), positionMs: "bad", durationMs: 0 }), null);
});

test("a refused progress.set never skips taking a finished episode off Mi cola", async () => {
  const p = await plugin();
  p.queueAdd(ep(1));
  const real = globalThis.kino;
  globalThis.kino = { ...real, progress: { set: async () => { throw new Error("refused"); } } };
  try {
    assert.equal(await p.playerEvent({ type: "x" }, { ref: R(1), positionMs: 99000, durationMs: 100000 }), null);
  } finally {
    globalThis.kino = real;
  }
  assert.ok(!p.queueHas("k1"));
});
