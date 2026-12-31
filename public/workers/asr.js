// 認識ワーカー: tinyasr (WebAssembly)。1 つの塊を 1 つの独立したファイルとして認識する。
// 並列実行の仕組みは tinyasr の web/index.html (Apache-2.0) を変更したもの。
let MEM, H = 0, ctl, runTask, x, M;
const mem = () => new Uint8Array(MEM.buffer), now = () => performance.now() / 1000;
const str = p => { if (!p) return null; const m = mem(); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.slice(p, e)); };
const put = b => { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; }, free = ([p, n]) => x.tinyasr_dealloc(p, n);

function parallel_for(n, task, ctx) {
  ctl[1] = n; ctl[4] = task; ctl[5] = ctx; Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0); Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
  for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
  for (let k = 0, d; (d = Atomics.load(ctl, 3)) < H; k++) if (k > 2000) Atomics.wait(ctl, 3, d, 1);
}

async function instantiate(m) {
  if (m.mt) {
    const helpers = []; let timer;
    try {
      MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true }); ctl = new Int32Array(new SharedArrayBuffer(64));
      const mod = new WebAssembly.Module(m.mt), ex = new WebAssembly.Instance(mod, { env: { memory: MEM, now, parallel_for } }).exports;
      runTask = ex.tinyasr_web_task; const STACK = 1 << 20;
      await new Promise((ok, ng) => {
        let up = 0; timer = setTimeout(() => ng(new Error("並列ワーカーの起動が時間切れ")), 10000);
        for (let k = 1; k < m.threads; k++) {
          const w = new Worker("asr-helper.js"); helpers.push(w); w.onerror = ng; w.onmessage = () => { if (++up === m.threads - 1) ok(); };
          w.postMessage({ mod, memory: MEM, ctl, top: ex.tinyasr_alloc(STACK) + STACK, tls: ex.tinyasr_alloc(ex.__tls_size.value) });
        }
      });
      H = helpers.length; return ex;
    } catch (e) { helpers.forEach(w => w.terminate()); runTask = null; H = 0; console.warn("1 スレッドで続けます:", e); } finally { clearTimeout(timer); }
  }
  const ex = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), { env: { now } }).exports; MEM = ex.memory; return ex;
}

function recognize(pcm) {
  const l = put(new TextEncoder().encode("ja\0")), err = x.tinyasr_alloc(512); mem()[err] = 0;
  // 日本語の聞き間違いを減らすため、次の語を決めるまで候補を3つ残す(4つにしても精度は変わらず、遅くなる)。
  const f = x.tinyasr_file_new(M, l[0], 3, err, 512), e = str(err); free(l); x.tinyasr_dealloc(err, 512);
  if (!f) throw new Error(e || "認識を開始できませんでした");
  const out = [], drain = () => { for (let r; (r = x.tinyasr_file_next(f)); ) out.push(...JSON.parse(str(r))); };
  try {
    for (let o = 0; o < pcm.length; o += 80000) {
      const c = pcm.subarray(o, o + 80000), p = x.tinyasr_alloc(c.length * 4); new Float32Array(MEM.buffer, p, c.length).set(c);
      x.tinyasr_file_push(f, p, c.length); x.tinyasr_dealloc(p, c.length * 4); drain();
    }
    x.tinyasr_file_finish(f); drain();
  } finally { x.tinyasr_file_free(f); }
  return out;
}

onmessage = async ({ data: m }) => {
  try {
    if (m.type === "init") {
      x = await instantiate(m);
      const a = put(new Uint8Array(m.model)), v = put(new Uint8Array(m.vad)), err = x.tinyasr_alloc(256); mem()[err] = 0;
      M = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256); free(a); free(v); const e = str(err); x.tinyasr_dealloc(err, 256);
      if (!M) throw new Error(e || "モデルを読み込めませんでした");
      if (H) x.tinyasr_set_parallel_for(M, x.tinyasr_web_parallel_for(), 0, H + 1);
      postMessage({ type: "ready", threads: H + 1 });
    } else postMessage({ type: "result", id: m.id, words: recognize(m.pcm), heap: MEM.buffer.byteLength });
  } catch (e) { postMessage({ type: "error", text: String(e?.message || e) }); }
};
