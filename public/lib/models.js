// gzip の断片単位で取得・検証・保存する。展開したデータは共有しない。
import { assets } from "./assets.js";

const reload = "新しい版が公開されています。ページを再読み込みしてください。";
const compatible = assets.asr.format === "gguf";
const CACHE = "mojiokoshi-models-v3", active = new Map();
const held = new Map(); // 先読みしたのに保存できなかった断片。捨てて取り直さないように、使うまで持つ(先読みはそこでやめるので 1 つだけ)
const list = names => [...new Set(typeof names === "string" ? [names] : names)];
const parts = names => list(names).flatMap(n => assets[n].parts);
const url = part => new URL(part.path, import.meta.url).href;
const storage = (async () => {
  let cache;
  try {
    cache = await caches.open(CACHE);
    if (!compatible) return cache; // 切り替え中に旧一覧を読んだら、保存したモデルには触れない
    const keep = new Set(parts(Object.keys(assets)).map(url));
    for (const k of await caches.keys()) if (k.startsWith("mojiokoshi-models-") && k !== CACHE) await caches.delete(k);
    for (const k of await cache.keys()) if (!keep.has(k.url)) await cache.delete(k);
  } catch {} // 保存できない環境では毎回取得する
  return cache;
})();

async function valid(part, b) {
  if (b.byteLength !== part.size) return false;
  if (!globalThis.crypto?.subtle) return true;
  const digest = await crypto.subtle.digest("SHA-256", b);
  return Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, "0")).join("") === part.sha256;
}

async function saved(part) {
  if (held.has(part.path)) return held.get(part.path);
  const cache = await storage;
  try {
    const hit = await cache?.match(url(part));
    if (!hit) return;
    const b = await hit.arrayBuffer();
    if (await valid(part, b)) return b;
    await cache.delete(url(part));
  } catch {}
}

// 案内の表示や先読みでは本文を開かない。使うときにだけハッシュを確かめる。
async function present(part) {
  try {
    const hit = await (await storage)?.match(url(part));
    return Number(hit?.headers.get("Content-Length")) === part.size;
  } catch { return false; }
}

export async function modelSize(names) {
  let size = 0;
  for (const part of parts(names)) if (!await present(part)) size += part.size;
  return size;
}
export const hasModel = async name => (await modelSize([name])) === 0;
export async function forgetModels(names = Object.keys(assets)) {
  const cache = await storage;
  for (const part of parts(names)) try { await cache?.delete(url(part)); } catch {}
}

function retryDelay(h, attempt) {
  const ms = h && (/^\d+$/.test(h) ? Number(h) * 1000 : Date.parse(h) - Date.now());
  return Math.min(30000, Math.max(ms || 0, 500 * 2 ** attempt));
}
async function download(part, job) {
  for (let i = 0; ; i++) {
    const ctrl = job.ctrl = new AbortController();
    let timer, delay, reader, permanent = false;
    const watch = () => { clearTimeout(timer); timer = setTimeout(() => { ctrl.abort(); reader?.cancel().catch(() => {}); }, 30000); };
    try {
      watch();
      const r = await fetch(url(part), { signal: ctrl.signal, cache: i ? "reload" : "default" });
      if (!r.ok) {
        permanent = (r.status !== 404 || i > 0) && r.status < 500 && // 404 は、公開直後の古い応答がブラウザに残っていることがあるので 1 度だけ取り直す
          r.status !== 429 && r.status !== 408;
        if (r.status === 404 && permanent) throw new Error(reload);
        if (permanent) throw new Error("モデルを取得できませんでした (" + r.status + ")");
        delay = r.headers.get("Retry-After");
        throw new TypeError("モデルの取得に失敗しました (" + r.status + ")");
      }
      const bytes = new Uint8Array(part.size); let got = 0;
      reader = r.body.getReader();
      for (;;) {
        watch();
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.length > part.size) throw new TypeError("モデルのサイズが違います。");
        bytes.set(value, got); got += value.length;
        job.report(got);
        if (!job.waiters.size) throw new Error("中止しました");
      }
      clearTimeout(timer);
      if (ctrl.signal.aborted || got !== part.size || !await valid(part, bytes)) throw new TypeError("モデルを正しくダウンロードできませんでした。");
      return bytes.buffer;
    } catch (e) {
      clearTimeout(timer);
      const timeout = ctrl.signal.aborted;
      ctrl.abort(); reader?.cancel().catch(() => {});
      if (!job.waiters.size || permanent) throw e;
      if (i >= 3) {
        if (timeout) throw new TypeError("モデルの受信が止まりました。");
        throw e instanceof TypeError ? e : new TypeError("モデルを取得できませんでした。通信を確認してください。");
      }
      await new Promise(resolve => {
        const t = setTimeout(resolve, retryDelay(delay, i));
        job.cancel = () => { clearTimeout(t); resolve(); };
      });
      if (!job.waiters.size) throw e;
    }
  }
}

async function obtain(part, job) {
  const hit = await saved(part);
  if (hit) return hit;
  if (!job.waiters.size) return;
  const b = await download(part, job);
  try { await (await storage)?.put(url(part), new Response(b, { headers: { "Content-Length": String(b.byteLength) } })); } catch { if (job.early) { held.clear(); held.set(part.path, b); } } // 容量不足でもそのまま使う
  return b;
}

// 進みを受け取る側の例外は、その人の Promise だけに返す。
function join(part, progress, signal, early) {
  let job = active.get(part.path);
  if (!job) {
    const waiters = new Set();
    job = { waiters, got: 0, report(n) {
      job.got = Math.max(n, job.got);
      for (const notify of waiters) notify(job.got);
    } };
    active.set(part.path, job);
    job.done = obtain(part, job).finally(() => {
      if (active.get(part.path) === job) active.delete(part.path);
    });
  }
  job.early ||= early;
  return new Promise((resolve, reject) => {
    const leave = e => {
      reject(e);
      if (job.waiters.delete(notify) && !job.waiters.size && active.get(part.path) === job) {
        active.delete(part.path); job.ctrl?.abort(); job.cancel?.();
      }
    };
    const notify = n => { try { progress(n); } catch (e) { leave(e); } }, quit = () => leave(stopped()); // 応答待ちややり直し待ちの間でも、すぐ抜ける
    job.waiters.add(notify); signal?.addEventListener("abort", quit);
    job.done.then(resolve, reject).finally(() => signal?.removeEventListener("abort", quit));
    signal?.aborted ? quit() : notify(job.got);
  });
}

const stopped = () => Object.assign(new Error("中止しました"), { aborted: true });
/** signal で中止できる。saveOnly は先読み用で、保存だけして展開しない */
export async function fetchModels(names, onProgress, { signal, saveOnly = false } = {}) {
  if (!compatible && list(names).includes("asr")) throw new Error(reload);
  if (saveOnly && !await storage) return; // 保存できない環境で先読みすると、2 度取ることになる
  const all = parts(names), total = all.reduce((s, p) => s + p.size, 0);
  const buffers = [], stored = await Promise.all(all.map(present));
  const counts = all.map((p, i) => stored[i] ? p.size : active.get(p.path)?.got || 0);
  let i = 0;
  const report = () => onProgress?.(counts.reduce((s, n) => s + n, 0), total);
  report();
  for (const name of list(names)) {
    const chunks = [];
    for (const p of assets[name].parts) {
      if (saveOnly && stored[i]) { i++; continue; }
      const b = await join(p, n => {
        if (n > counts[i]) { counts[i] = n; report(); }
      }, signal, saveOnly);
      if (saveOnly && held.has(p.path)) throw new Error("保存できないので、先読みをやめます。");
      if (!saveOnly) held.delete(p.path);
      if (counts[i] !== p.size) { counts[i] = p.size; report(); }
      i++;
      if (!saveOnly) chunks.push(b);
    }
    if (!saveOnly) {
      const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"));
      chunks.length = 0;
      try { buffers.push(await new Response(stream).arrayBuffer()); }
      catch {
        await forgetModels([name]);
        throw new Error("モデルを展開できませんでした。もう一度お試しください。");
      }
    }
  }
  if (!saveOnly) return buffers;
}
export const prefetch = (names, onProgress, signal) => fetchModels(names, onProgress, { signal, saveOnly: true }).finally(() => { if (signal?.aborted) held.clear(); });
export const fetchModel = async (name, onProgress, signal) => (await fetchModels([name], onProgress, { signal }))[0];
