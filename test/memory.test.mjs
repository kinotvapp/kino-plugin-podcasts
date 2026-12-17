import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePod, plugin } from "./harness.mjs";

export const ep = (n, showId = "7", extra = {}) => ({ key: "k" + n, showId, title: "Ep " + n, date: 1000 + n, secs: 600, audio: `https://cdn.example/${n}.mp3`, mime: "audio/mpeg", ...extra });
const feed = (p, id, data) => p.kino.storage.set("feed:" + id, JSON.stringify({ at: Date.now(), data }));

test("queue: add, no repeats, capped at 50, remove, has, total", async () => {
  const p = await plugin();
  for (let i = 1; i <= 55; i++) p.queueAdd(ep(i), "Show");
  assert.equal(p.queueList().length, 50);
  assert.equal(p.queueAdd(ep(1)), true);
  assert.equal(p.queueList().length, 50);
  assert.equal(p.queueAdd(ep(60)), false);
  assert.ok(p.queueHas("k50") && !p.queueHas("k51"));
  assert.equal(p.queueTotalSecs(), 50 * 600);
  assert.equal(p.queueList()[0].show, "Show");
  p.queueRemove("k50");
  assert.ok(!p.queueHas("k50"));
});

test("queue: move one place, stopping at the ends", async () => {
  const p = await plugin();
  for (const i of [1, 2, 3]) p.queueAdd(ep(i));
  const keys = () => p.queueList().map((e) => e.key);
  p.queueMove("k1", -1);
  assert.deepEqual(keys(), ["k1", "k2", "k3"]);
  p.queueMove("k3", 1);
  assert.deepEqual(keys(), ["k1", "k2", "k3"]);
  p.queueMove("k1", 1);
  assert.deepEqual(keys(), ["k2", "k1", "k3"]);
  p.queueMove("k3", -1);
  assert.deepEqual(keys(), ["k2", "k3", "k1"]);
  p.queueMove("nope", 1);
  assert.deepEqual(keys(), ["k2", "k3", "k1"]);
});

test("follows capped at 100 newest first; history capped at 30 and deduped", async () => {
  const p = await plugin();
  for (let i = 1; i <= 105; i++) p.follow({ id: String(i), title: "S" + i });
  assert.equal(p.following().length, 100);
  assert.equal(p.following()[0].id, "105");
  p.unfollow("105");
  assert.equal(p.following()[0].id, "104");
  for (let i = 1; i <= 35; i++) p.recordPlayed(ep(i));
  p.recordPlayed(ep(35), { posMs: 5, durMs: 10 });
  const h = p.historyList();
  assert.equal(h.length, 30);
  assert.equal(h[0].ep.key, "k35");
  assert.equal(h[0].posMs, 5);
});

test("corrupt data never throws and bad entries are filtered", async () => {
  const p = await plugin();
  p.kino.storage.set("q1", JSON.stringify([null, 5, ep(1), { key: "x" }]));
  p.kino.storage.set("hist1", "{broken");
  p.kino.storage.set("sess1", "{broken");
  p.kino.storage.set("fol1", '{"a":1}');
  p.kino.storage.set("seen1", "[1]");
  assert.deepEqual(p.queueList().map((e) => e.key), ["k1"]);
  assert.deepEqual(p.historyList(), []);
  assert.equal(p.readSession(), null);
  assert.deepEqual(p.following(), []);
  assert.deepEqual(p.newEpisodes(), []);
  p.queueAdd(ep(2));
  p.follow({ id: "1", title: "S" });
  assert.equal(p.queueList().length, 2);
});

test("session round trip and the pin flag", async () => {
  const p = await plugin();
  p.startSession({ kind: "list", refs: ["ep:7:k1"], pending: [ep(2), { bad: 1 }], at: 5 });
  const s = p.readSession();
  assert.equal(s.kind, "list");
  assert.deepEqual(s.pending.map((e) => e.key), ["k2"]);
  assert.equal(p.pinAsked(), false);
  p.setPinAsked();
  assert.equal(p.pinAsked(), true);
});

test("full storage: the caches give way, the queue does not", async () => {
  const p = await plugin();
  p.kino.storage.set("feed:1", JSON.stringify({ at: 1, data: [], pad: "x".repeat(20000) }));
  p.kino.storage.set("top1:US", JSON.stringify({ at: 2, data: [], pad: "y".repeat(20000) }));
  const used = () => JSON.stringify(Object.fromEntries(p.kino.storage.keys().map((k) => [k, p.kino.storage.get(k)]))).length;
  let n = 256 * 1024 - used() - 60;
  for (;;) { try { p.kino.storage.set("pad", "z".repeat(n)); break; } catch { n -= 10; } }
  assert.throws(() => p.kino.storage.set("q1", JSON.stringify([ep(1)])), { code: "too_large" });
  assert.equal(p.queueAdd(ep(1)), true);
  assert.ok(p.queueHas("k1"));
  assert.ok(["feed:1", "top1:US"].some((k) => !p.kino.storage.keys().includes(k)));
  assert.ok(p.kino.storage.keys().includes("pad"));
});

test("newEpisodes: newer than seen, not queued or heard, newest first, once each", async () => {
  const p = await plugin();
  p.follow({ id: "7", title: "Siete" });
  p.follow({ id: "8", title: "Ocho" });
  p.kino.storage.set("seen1", JSON.stringify({ 7: 1002, 8: 0 }));
  feed(p, "7", [ep(5), ep(4), ep(4), ep(3), ep(2)]);
  feed(p, "8", [ep(9, "8"), ep(7, "8"), ep(7, "8")]);
  p.queueAdd(ep(4));
  p.recordPlayed(ep(7, "8"));
  const out = p.newEpisodes();
  assert.deepEqual(out.map((e) => [e.showId, e.key, e.show]), [["8", "k9", "Ocho"], ["7", "k5", "Siete"], ["7", "k3", "Siete"]]);
  p.markSeen("7", 5000);
  assert.deepEqual(p.newEpisodes().map((e) => e.key), ["k9"]);
});

test("home: Mi cola row from the queue's shows", async () => {
  const f = fakePod({ top: [] });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  p.queueAdd(ep(1), "Siete");
  p.queueAdd(ep(2), "Siete");
  p.queueAdd(ep(3, "8"), "Ocho");
  const rows = await p.home();
  assert.equal(rows[0].id, "queue");
  assert.deepEqual(rows[0].items.map((i) => [i.ref, i.title]), [["pod:7", "Siete"], ["pod:8", "Ocho"]]);
});

test("resolve: an episode the feed no longer lists still plays from Mi cola, the session or the history", async () => {
  const FEED = "https://feeds.example/a.xml";
  const raw = [{ collectionId: 7, collectionName: "S", artistName: "A", feedUrl: FEED }];
  const xml = `<rss><channel><title>S</title><item><title>New</title><guid>new</guid><enclosure url="https://cdn.example/new.mp3" type="audio/mpeg"/></item></channel></rss>`;
  const f = fakePod({ lookup: raw, feeds: { [FEED]: xml } });
  const p = await plugin({ fetchImpl: f.fetchImpl });
  p.queueAdd(ep(1, "7", { mime: "audio/x-m4a" }));
  p.startSession({ refs: [], pending: [ep(2)], at: 1 });
  p.recordPlayed(ep(3));
  assert.deepEqual(await p.resolve("ep:7:k1"), { url: "https://cdn.example/1.mp3", mime: "audio/mp4" });
  assert.equal((await p.resolve("ep:7:k2")).url, "https://cdn.example/2.mp3");
  assert.equal((await p.resolve("ep:7:k3")).url, "https://cdn.example/3.mp3");
  await assert.rejects(p.resolve("ep:7:k9"), { code: "not_found" });
  const down = await plugin({ fetchImpl: fakePod({ fail: { "itunes.apple.com": "network" } }).fetchImpl });
  down.queueAdd(ep(1));
  assert.equal((await down.resolve("ep:7:k1")).url, "https://cdn.example/1.mp3");
});

test("resolve: a stored episode without an https audio is not a hit", async () => {
  const p = await plugin({ fetchImpl: fakePod({ fail: { "itunes.apple.com": "network" } }).fetchImpl });
  p.recordPlayed({ key: "k1", showId: "7", title: "bare" });
  p.queueAdd(ep(2, "7", { audio: "http://cdn.example/2.mp3" }));
  p.queueAdd(ep(3, "7", { audio: "https://cdn.example/" + "x".repeat(1100) }));
  for (const k of ["k1", "k2", "k3"]) await assert.rejects(p.resolve("ep:7:" + k), { code: "unavailable" });
  const ok = await plugin({ fetchImpl: fakePod({ lookup: [{ collectionId: 7, collectionName: "S", feedUrl: "https://f.example/a.xml" }] }).fetchImpl });
  ok.recordPlayed({ key: "k1", showId: "7", title: "bare" });
  await assert.rejects(ok.resolve("ep:7:k1"), { code: "not_found" });
});

test("browsing evicts the other feeds before a followed show's", async () => {
  const p = await plugin();
  p.follow({ id: "1", title: "Mine", feedUrl: "https://f.example/1.xml" });
  p.kino.storage.set("feed:1", JSON.stringify({ at: 1, data: [ep(1, "1")] })); // the oldest of all
  for (let i = 2; i <= 30; i++) p.kino.storage.set("feed:" + i, JSON.stringify({ at: 100 + i, data: [ep(i, String(i))] }));
  const net = fakePod({ lookup: [{ collectionId: 99, collectionName: "N", feedUrl: "https://f.example/99.xml" }], feeds: { "https://f.example/99.xml": '<rss><channel><item><title>x</title><guid>x</guid><enclosure url="https://c.example/x.mp3"/></item></channel></rss>' } });
  const q = await plugin({ fetchImpl: net.fetchImpl });
  for (let i = 1; i <= 30; i++) q.kino.storage.set("feed:" + i, p.kino.storage.get("feed:" + i) || "");
  q.follow({ id: "1", title: "Mine", feedUrl: "https://f.example/1.xml" });
  await q.feedOf({ id: "99", feedUrl: "https://f.example/99.xml" });
  const keys = q.kino.storage.keys().filter((k) => k.startsWith("feed:"));
  assert.ok(keys.includes("feed:1") && keys.includes("feed:99"));
  assert.equal(keys.length, 20);
});

test("newEpisodes rows fall back to the show's art", async () => {
  const p = await plugin();
  p.follow({ id: "7", title: "Siete", art: "https://a.example/show.jpg" });
  p.kino.storage.set("seen1", JSON.stringify({ 7: 0 }));
  feed(p, "7", [ep(5, "7"), ep(6, "7", { art: "https://a.example/own.jpg" })]);
  assert.deepEqual(p.newEpisodes().map((e) => e.art).sort(), ["https://a.example/own.jpg", "https://a.example/show.jpg"]);
});

test("worst case: the user keys stay under 200 KB in UTF-8 bytes (256 KB is the whole storage)", async () => {
  const WIDE = "ñá😀".repeat(70); // 2- and 4-byte characters, over every title cap
  const p = await plugin();
  const big = (n, showId) => ep(n, showId, { title: WIDE, show: WIDE, art: "https://a.example/" + "a".repeat(130), audio: "https://c.example/" + "b".repeat(380), mime: "m".repeat(100) });
  for (let i = 1; i <= 50; i++) p.queueAdd(big(i, "7"));
  for (let i = 100; i < 130; i++) p.recordPlayed(big(i, "8"));
  for (let i = 1; i <= 100; i++) p.follow({ id: String(1000 + i), title: WIDE, author: WIDE, art: "https://a.example/" + "a".repeat(130), feedUrl: "https://f.example/" + "f".repeat(180) });
  p.startSession({ refs: Array.from({ length: 500 }, (_, i) => `ep:9:${"r".repeat(20)}${i}`), pending: Array.from({ length: 500 }, (_, i) => big(200 + i, "9")), at: 1 });
  assert.equal(p.queueList().length, 50);
  assert.equal(p.following().length, 100);
  assert.equal(p.readSession().pending.length, 30);
  const size = ["q1", "fol1", "seen1", "hist1", "sess1", "pin1"].reduce((n, k) => n + Buffer.byteLength(p.kino.storage.get(k) || ""), 0);
  assert.ok(size < 200 * 1024, "user keys are " + size + " " + ["q1", "fol1", "seen1", "hist1", "sess1"].map((k) => k + ":" + Buffer.byteLength(p.kino.storage.get(k) || "")).join(" "));
});
