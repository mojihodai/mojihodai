import { watch } from "./timeout.js";
import { fetchModels, forgetModels, modelSize } from "./models.js";
import { RATE } from "./audio.js";
import { piece, split } from "./chunk.js";
import { filler, missed, MIN_GAP, voiceLevel } from "./gaps.js";

const stopped = () => Object.assign(new Error("中止しました"), { aborted: true });
const names = ["asr", "vad"];

// 補完の失敗は元の塊に重なることがある。確定した再開位置の配列は書き換えない。
function mergeSkipped(ranges) {
  const out = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a < last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function workerCount(device) {
  const mobile = device.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(device.userAgent) ||
    (device.platform === "MacIntel" && device.maxTouchPoints > 1);
  const cores = device.hardwareConcurrency || 1;
  if (mobile || cores < 2) return 1;
  return cores <= 8 ? 2 : 3;
}

// 同じページでの再実行に備え、Worker を終了してもコードと WASM だけは持っておく。
async function runtime(signal) {
  const get = async path => {
    const r = await fetch(new URL(path, import.meta.url), { mode: "same-origin", signal });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r.arrayBuffer();
  };
  const [glue, functions, worker, relaxed] = await Promise.all([
    get("../vendor/chibi.js"), get("./chibi.js"), get("../workers/asr-v2.js"), get("../vendor/chibi-relaxed.wasm")
  ]);
  const wasm = WebAssembly.validate(relaxed) ? relaxed : await get("../vendor/chibi.wasm");
  return { wasm, script: new Blob([glue, "\n", functions, "\n", worker], { type: "text/javascript" }) };
}

export class Asr {
  gen = 0;
  workers = [];

  async load(onProgress, signal) {
    const g = this.gen, alive = () => { if (g !== this.gen || signal?.aborted) throw stopped(); };
    if (!this.model) {
      const pair = await fetchModels(names, (got, total) => { alive(); onProgress?.(got, total); }, { signal });
      alive();
      [this.model, this.vad] = pair;
    }
    if (!this.runtime) this.runtime = await runtime(signal);
    alive();
    if (this.w) return;
    const count = workerCount(navigator);
    try { await this.start(count); } catch (e) {
      alive();
      if (count === 1) throw e;
      console.warn("認識ワーカーを 1 つで起動します:", e);
      await this.start(1);
    }
  }

  async start(count) {
    this.close();
    const g = this.gen, { script, wasm } = this.runtime, url = URL.createObjectURL(script);
    try {
      for (let i = 0; i < count; i++) this.workers.push(new Worker(url, { type: "module" }));
      this.w = this.workers[0];
      await Promise.all(this.workers.map(w => this.call({ type: "init", wasm, model: this.model, vad: this.vad }, "ready", 60000, w)));
      this.threads = count;
    } catch (e) {
      if (g !== this.gen) throw stopped();
      this.close();
      if (count === 1 && e.inside) { this.model = this.vad = null; await forgetModels(names); }
      throw e;
    } finally { URL.revokeObjectURL(url); }
  }

  close() {
    for (const w of this.workers) { w.terminate(); w.cancel?.(); }
    this.workers = []; this.w = null;
  }
  stop() { this.gen++; this.close(); }
  async finish() {
    this.stop();
    const g = this.gen;
    // 次回もダウンロードせずに読めるときだけ、展開済みのモデルを手放す。
    if (await modelSize(names) === 0 && g === this.gen) this.model = this.vad = null;
  }

  call(msg, want, ms, w = this.w) {
    let cancelTimer;
    return new Promise((ok, ng) => {
      cancelTimer = watch(ms, () => ng(new Error("認識が応答しなくなりました")));
      w.cancel = () => ng(stopped());
      w.onmessage = ({ data: m }) => {
        if (m.type !== want) return ng(Object.assign(new Error(m.text), { inside: true }));
        w.heap = m.heap;
        this.heap = this.workers.reduce((sum, worker) => sum + (worker.heap || 0), 0);
        ok(m);
      };
      w.onerror = e => ng(new Error(e.message || "認識ワーカーが停止しました"));
      w.postMessage(msg, msg.pcm ? [msg.pcm.buffer] : []);
    }).finally(() => { cancelTimer(); w.cancel = w.onmessage = w.onerror = null; });
  }

  async recognize(pcm, a, b, w) {
    const { x, lead } = piece(pcm, a, b);
    const { words } = await this.call({ type: "piece", pcm: x }, "result", 30000 + ((b - a) / RATE) * 5000, w);
    return { words, lead };
  }

  async piece(pcm, a, b, id, pending) {
    const g = this.gen, alive = () => { if (g !== this.gen) throw stopped(); };
    const go = async () => {
      if (!this.w) await this.start(1);
      alive();
      return this.recognize(pcm, a, b, this.w);
    };
    let r;
    try {
      r = await (pending || go());
      if (r.error) throw r.error;
    } catch (e) {
      alive();
      if (e.aborted) throw e;
      // 未確定の先読みを捨て、失敗した塊だけ 1 Worker でやり直す。
      console.warn("認識をやり直します:", e);
      this.close();
      try { r = await go(); } catch (e2) {
        alive(); this.close();
        if (e2.aborted || ++this.bad >= 3) throw e2;
        console.warn("認識できない区間を飛ばします:", a / RATE, b / RATE, e2);
        this.skipped = mergeSkipped([...this.skipped, [a / RATE, b / RATE]]); return [];
      }
    }
    alive(); this.bad = 0;
    const o = a / RATE - r.lead, fit = t => Math.min(b / RATE, Math.max(a / RATE, o + t));
    return r.words.map(w => ({ text: w.text, start: fit(w.start), end: fit(w.end), join: !!w.join, piece: id }));
  }
  /** onWords(words, 済んだ割合, 再開位置): words は {text, start, end, join, piece}。時刻は録音の先頭からの秒 */
  async run(pcm, onWords, { recover = true, resume = {} } = {}) {
    const gen = this.gen, alive = () => { if (this.gen !== gen) throw stopped(); };
    let { id = 0, last = 0, level = null } = resume; this.recovered = 0; this.skipped = mergeSkipped(resume.skipped || []); this.bad = 0;
    // from〜to 秒に声があるのに文字がなければ、そこだけ認識し直す。何か出たら残りの隙間も同じように調べる
    // room: 調べてよい長さの上限。毎回 0.3 秒以上短くするので必ず終わる(時刻が端に寄ると同じ区間を繰り返すため)
    const fill = async (from, to, room = Infinity) => {
      alive();
      if (to - from > room) return [];
      const g = recover && missed(pcm, from, to, level); if (!g) return [];
      const ws = await this.piece(pcm, ...g, id++); if (filler(ws.map(w => w.text).join(""))) return []; // 雑音は「うん。うんうん。」になりやすい
      this.recovered++; return weave(ws, from, to, Math.min(room, to - from) - 0.3);
    };
    const weave = async (ws, from, to, room) => {
      const out = [];
      for (const w of ws) {
        if (w.start - from >= MIN_GAP) out.push(...await fill(from, w.start, room));
        if (w.text) out.push(w); // 省いたフィラーは区間だけ使い、本文にも履歴にも渡さない
        from = Math.max(from, w.end);
      }
      if (to - from >= MIN_GAP) out.push(...await fill(from, to, room));
      return out;
    };
    // 先読みは各 Worker に 1 塊まで。取り出した Worker で補完を終えてから次を渡す。
    // id は補完でも進むので、先読み時には割り振らない。
    const chunks = split(pcm, resume.offset), pool = this.workers, queue = [];
    let next = 0;
    const send = w => {
      if (next >= chunks.length) return;
      const [a, b] = chunks[next++];
      queue.push({ w, pending: this.recognize(pcm, a, b, w).catch(error => ({ error })) });
    };
    if (pool.length > 1) pool.forEach(send);
    for (const [a, b] of chunks) {
      alive();
      const task = pool === this.workers && queue.shift();
      if (task) this.w = task.w;
      const ws = await this.piece(pcm, a, b, id++, task?.pending), end = b / RATE;
      level = voiceLevel(pcm, ws.filter(w => w.text)) ?? level;
      // 塊の終わりの隙間は次の塊の頭とまとめて調べる。長く空いたら待たずに調べる
      const tail = ws.reduce((t, w) => Math.max(t, w.end), last), now = b === pcm.length || end - tail > 6, out = await weave(ws, last, now ? end : tail);
      alive();
      last = now ? end : tail; onWords(out, b / pcm.length, { offset: b, id, last, level, ...(this.skipped.length ? { skipped: this.skipped } : {}) });
      alive();
      if (task && pool === this.workers) send(task.w);
    }
  }
}
