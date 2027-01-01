import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { hash } from "../tools/pack.mjs";
import { assets } from "../public/lib/assets.js";

// 小さい gzip を分割し、実際の展開まで試す。
const data = new Map(), raw = Buffer.from("モデルの中身");
function fixture(name, cuts) {
  const b = gzipSync(name === "asr" ? raw : Buffer.from(name)), parts = [];
  let begin = 0;
  for (const end of [...cuts, b.length]) {
    const bytes = b.subarray(begin, end), sha256 = hash(bytes), path = "/data/" + sha256.slice(0, 16) + ".bin";
    data.set(path, bytes); parts.push({ path, sha256, size: bytes.length });
    begin = end;
  }
  assets[name] = { ...assets[name], parts, size: b.length };
}
fixture("asr", [10, 22]); fixture("vad", []);
const asr = assets.asr, vad = assets.vad, path = url => new URL(url.url || url).pathname;
const response = url => new Response(data.get(path(url)), { headers: { "Content-Length": "9999" } });
let id = 0;
async function setup(t, { full, unavailable, request = response } = {}) {
  const db = new Map([["/data/old.bin", {}]]), calls = [], deleted = [], reads = [];
  const cache = {
    keys: async () => [...db.keys()].map(p => ({ url: new URL(p, import.meta.url).href })),
    delete: async url => db.delete(path(url)),
    match: async url => {
      const k = path(url), item = db.get(k);
      if (item) return { headers: item.headers, arrayBuffer: async () => { reads.push(k); return item.b.slice(0); } };
    },
    put: async (url, r) => {
      if (full) throw new DOMException("容量不足", "QuotaExceededError");
      db.set(path(url), { b: await r.arrayBuffer(), headers: r.headers });
    }
  };
  globalThis.caches = unavailable ? undefined : {
    open: async () => cache, keys: async () => ["mojiokoshi-models-v1", "other"], delete: async k => deleted.push(k)
  };
  t.mock.method(globalThis, "fetch", (url, opts) => { calls.push(path(url)); return request(url, opts, calls.length); });
  const api = await import("../public/lib/models.js?test=" + ++id);
  return { ...api, db, calls, deleted, reads };
}

test("先読みは展開せず、案内の表示と再度の先読みでも保存済みの本文を読まない", async t => {
  const m = await setup(t), progress = [], total = asr.size + vad.size;
  assert.equal(await m.modelSize(["asr", "vad"]), total);
  assert.deepEqual(m.deleted, ["mojiokoshi-models-v1"]); assert.equal(m.db.size, 0);
  t.mock.method(globalThis, "DecompressionStream", () => { throw new Error("展開しました"); });
  assert.equal(await m.prefetch(["asr", "vad"], (a, b) => progress.push([a, b])), undefined);
  assert.deepEqual(progress, [0, 10, 22, asr.size, total].map(n => [n, total]));
  assert.ok(await m.hasModel("asr")); assert.equal(await m.modelSize(["asr", "vad"]), 0);
  await m.prefetch(["vad", "asr"]);
  assert.deepEqual(m.reads, []); assert.equal(m.calls.length, 4);
  await m.forgetModels(["asr"]); assert.ok(await m.hasModel("vad")); assert.equal(await m.modelSize(["asr", "vad"]), asr.size);
  await m.forgetModels(); assert.equal(m.db.size, 0);
});

test("ブラウザに残った古い 404 は、キャッシュを使わず 1 度だけ取り直す", async t => {
  const modes = [], m = await setup(t, { request: (url, opts, n) => { modes.push(opts.cache); return n === 1 ? new Response(null, { status: 404 }) : response(url); } });
  await m.prefetch(["vad"]); assert.deepEqual(modes, ["default", "reload"]); assert.ok(await m.hasModel("vad"));
});

test("取り直しても 404 なら再読み込みを案内し、次回は残った断片から再開する", async t => {
  const m = await setup(t, { request: (url, _, n) => n === 2 || n === 3 ? new Response(null, { status: 404 }) : response(url) });
  await assert.rejects(m.prefetch(["asr"]), { message: "新しい版が公開されています。ページを再読み込みしてください。" });
  assert.equal(m.calls.length, 3); assert.equal(m.db.size, 1); assert.equal(await m.modelSize(["asr"]), asr.size - 10);
  const progress = [];
  assert.deepEqual(Buffer.from(await m.fetchModel("asr", a => progress.push(a))), raw);
  assert.deepEqual(progress, [10, 22, asr.size]); assert.equal(m.calls.length, 5);
});

test("先読みの途中で合流し、1 人だけ中止しても残りは独立した転送可能なバッファを受け取る", async t => {
  let controller, signal;
  const m = await setup(t, { request(url, opts, n) {
    if (n !== 1) return response(url);
    signal = opts.signal;
    return new Response(new ReadableStream({ start(c) { controller = c; c.enqueue(data.get(path(url)).subarray(0, 5)); } }));
  } });
  const first = Promise.withResolvers(), stop = new Error("中止");
  const pre = m.prefetch(["asr"], n => { if (n === 5) first.resolve(); if (n > 5) throw stop; });
  await first.promise;
  const progress = [], joined = Promise.withResolvers();
  const a = m.fetchModel("asr", n => progress.push(n)), b = m.fetchModel("asr", () => joined.resolve());
  await joined.promise;
  controller.enqueue(data.get(asr.parts[0].path).subarray(5)); controller.close();
  await assert.rejects(pre, e => e === stop);
  const [x, y] = await Promise.all([a, b]);
  assert.deepEqual(progress, [5, 10, 22, asr.size]); assert.equal(m.calls.length, 3); assert.equal(signal.aborted, false);
  structuredClone(x, { transfer: [x] }); assert.equal(x.byteLength, 0); assert.deepEqual(Buffer.from(y), raw);
});

test("最後の呼び出し元が中止したら fetch を止め、直後にやり直せる", async t => {
  let signal;
  const m = await setup(t, { request(url, opts) { signal = opts.signal; return response(url); } });
  const stop = { aborted: true };
  await assert.rejects(m.fetchModel("asr", n => { if (n) throw stop; }), e => e === stop);
  assert.ok(signal.aborted); assert.equal(m.db.size, 0);
  assert.deepEqual(Buffer.from(await m.fetchModel("asr")), raw);
});

test("保存後の長さ違い・同サイズの破損は該当断片だけ取り直す", async t => {
  const m = await setup(t);
  await m.prefetch(["asr"]);
  const [x, y] = asr.parts;
  m.db.get(x.path).b = new ArrayBuffer(9);
  new Uint8Array(m.db.get(y.path).b)[0] ^= 1;
  assert.deepEqual(Buffer.from(await m.fetchModel("asr")), raw);
  assert.deepEqual(m.calls.slice(3), [x.path, y.path]);
  m.db.get(x.path).headers.set("Content-Length", "1");
  assert.equal(await m.hasModel("asr"), false); assert.equal(await m.modelSize(["asr"]), x.size);
});

test("429 の Retry-After、503、通信断は待って再試行する", async t => {
  const timers = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    timers.push(ms); if (ms !== 30000) queueMicrotask(fn);
  });
  const m = await setup(t, { request(url, _, n) {
    if (n === 1) return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
    if (n === 2) return new Response(null, { status: 503 });
    if (n === 3) throw new TypeError("offline");
    return response(url);
  } });
  await m.prefetch(["vad"]); assert.equal(m.calls.length, 4);
  assert.deepEqual(timers.filter(n => n !== 30000), [2000, 1000, 2000]);
});

test("受信停止は打ち切り、再試行の上限で TypeError を返す", async t => {
  t.mock.method(globalThis, "setTimeout", fn => queueMicrotask(fn));
  const m = await setup(t, { request: (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))) });
  await assert.rejects(m.prefetch(["vad"]), TypeError); assert.equal(m.calls.length, 4);
});

for (const mode of ["full", "unavailable"]) test("保存できなくても展開できる " + mode, async t => {
  const m = await setup(t, { [mode]: true });
  assert.deepEqual(Buffer.from(await m.fetchModel("asr")), raw);
  assert.equal(await m.hasModel("asr"), false);
});

test("crypto.subtle がなくても末尾が欠けた断片を保存しない", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
  t.after(() => Object.defineProperty(globalThis, "crypto", descriptor));
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { if (ms !== 30000) queueMicrotask(fn); });
  const m = await setup(t, { request: (url, _, n) => n === 1 ? new Response(data.get(path(url)).subarray(0, -1)) : response(url) });
  await m.prefetch(["vad"]);
  assert.equal(m.calls.length, 2); assert.ok(await m.hasModel("vad"));
});

test("受信中に止まったらストリームを中断し、次の応答を使う", async t => {
  let interrupted = false;
  const timers = new Map();
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    if (ms === 30000) timers.set(fn, true); else queueMicrotask(fn);
    return fn;
  });
  t.mock.method(globalThis, "clearTimeout", fn => timers.delete(fn));
  const m = await setup(t, { request(url, _, n) {
    if (n > 1) return response(url);
    return new Response(new ReadableStream({
      start(c) { c.enqueue(data.get(path(url)).subarray(0, 1)); },
      cancel() { interrupted = true; }
    }));
  } });
  await m.prefetch(["vad"], n => { if (n === 1) queueMicrotask(() => { for (const fn of timers.keys()) fn(); }); });
  assert.ok(interrupted); assert.equal(m.calls.length, 2);
});

test("保存できないときは先読みを最初の 1 つでやめ、その断片は取り直さない", async t => {
  const m = await setup(t, { full: true });
  await assert.rejects(m.prefetch(["asr"]), /先読み/); assert.equal(m.calls.length, 1);
  assert.deepEqual(Buffer.from(await m.fetchModel("asr")), raw); assert.equal(m.calls.length, 3);
  const n = await setup(t, { unavailable: true }); await n.prefetch(["asr"]); assert.equal(n.calls.length, 0);
});

test("やり直し待ちの間に中止したら、そのあと取りに行かない", async t => {
  const m = await setup(t, { request: () => new Response(null, { status: 503 }) }), ctrl = new AbortController();
  const p = m.prefetch(["asr"], null, ctrl.signal); while (!m.calls.length) await new Promise(r => setTimeout(r, 5));
  ctrl.abort(); await assert.rejects(p, { aborted: true }); await new Promise(r => setTimeout(r, 1200)); assert.equal(m.calls.length, 1);
});

test("旧版のモデル一覧なら再読み込みを案内し、保存済みの断片を消さない", async t => {
  const format = asr.format;
  delete asr.format; t.after(() => { asr.format = format; });
  const m = await setup(t);
  await m.modelSize(["asr", "vad"]);
  await assert.rejects(m.prefetch("asr"), /新しい版が公開されています。ページを再読み込みしてください。/);
  await assert.rejects(m.fetchModels(["asr", "vad"]), /再読み込み/);
  assert.ok(m.db.has("/data/old.bin"));
  assert.deepEqual(m.deleted, []); assert.deepEqual(m.calls, []);
});
