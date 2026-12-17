// How these tests reach the plugin: a fake iTunes + RSS network (fetchImpl), the kit's `kino` (createKino), and either a
// direct call of the exports or one call checked with the app's rules (validate).
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const SDK = existsSync(join(root, "sdk", "run.mjs")) ? join(root, "sdk") : join(root, "..", "sdk");
const kit = (file) => import(pathToFileURL(join(SDK, file)).href);
const { validateManifest } = await kit("contract.mjs");
const { createKino, shownSentence } = await kit("kino-shim.mjs");
const { validate } = await kit("validate.mjs");
const { resolvePalette } = await kit("palette.mjs");
export { shownSentence, validate, resolvePalette };

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/**
 * A fake iTunes + RSS network. `search`/`lookup` are the `results` arrays of iTunes' /search and /lookup, `top` the feed
 * `results` of the marketing-tools Top JSON, `feeds` maps a feed URL to an xml string or a ready Response, and `fail` maps a
 * host to a status (or "network" to throw). Records every asked URL, its request headers and the fetch options
 * (`maxBytes`, `timeoutMs`, ...) kino.fetch passed down.
 */
export function fakePod({ search = [], lookup = [], top = [], feeds = {}, fail = {} } = {}) {
  const asked = [];
  const headers = [];
  const options = [];
  const fetchImpl = async (url, init = {}) => {
    asked.push(String(url));
    headers.push({ ...(init.headers || {}) });
    options.push({ maxBytes: init.maxBytes, timeoutMs: init.timeoutMs, ...init });
    const u = new URL(url);
    const f = fail[u.hostname];
    if (f === "network") throw new TypeError("fetch failed");
    if (f) return new Response("down", { status: f });
    if (u.hostname === "itunes.apple.com") {
      if (u.pathname === "/search") return json({ resultCount: search.length, results: search });
      if (u.pathname === "/lookup") return json({ resultCount: lookup.length, results: lookup });
    }
    if (u.hostname === "rss.marketingtools.apple.com") return json({ feed: { results: top } });
    if (Object.hasOwn(feeds, String(url))) {
      const body = feeds[String(url)];
      return body instanceof Response ? body.clone() : new Response(body, { status: 200, headers: { "content-type": "application/xml" } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, asked, headers, options };
}

// Loaded from a temp .mjs copy, as the kit's runner does. `kino` is a global read at call time, so each plugin() swaps it.
let loaded = null;
async function exportsOf() {
  if (!loaded) {
    const copy = join(mkdtempSync(join(tmpdir(), "kino-podcast-")), "plugin.mjs");
    copyFileSync(join(root, "plugin.js"), copy);
    loaded = await import(pathToFileURL(copy).href);
  }
  return loaded;
}

/** The plugin's exports with a fresh `kino` (its own empty storage), to call directly and in sequence. `now` is a clock (ms). */
export async function plugin({ config = {}, lang = "es-CO", fetchImpl, queueRevoked, now } = {}) {
  const manifest = validateManifest(readFileSync(join(root, "kino-plugin.json"), "utf8"));
  assert.ok(manifest.ok, manifest.message);
  const { kino, resetBudget, queue } = createKino(manifest.manifest, { config, lang, fetchImpl, ...(queueRevoked ? { queueRevoked } : {}), ...(now ? { now } : {}) });
  globalThis.kino = kino;
  const calls = {};
  for (const [name, fn] of Object.entries(await exportsOf())) {
    calls[name] = typeof fn === "function" ? (...args) => (resetBudget(), fn(...args)) : fn;
  }
  return { ...calls, kino, queue };
}

/** One call the way Kino makes it, checked with the app's rules: nothing refused, nothing dropped. */
export async function checked(fn, args, { config = {}, fetchImpl } = {}) {
  const r = await validate(root, { run: fn, args, config, fetchImpl });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.drops, []);
  return r.output;
}

/** The error a call rejects with (the test fails if it resolves). */
export async function rejection(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  assert.fail("expected the call to fail");
}
