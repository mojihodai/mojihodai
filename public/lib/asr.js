import { watch } from "./timeout.js";
import { fetchModels, forgetModels, modelSize } from "./models.js";
import { RATE } from "./audio.js";
import { piece, split } from "./chunk.js";
import { filler, missed, MIN_GAP, voiceLevel } from "./gaps.js";

const get = async p => { const r = await fetch(new URL(p, document.baseURI)); if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.arrayBuffer(); };
const pick = async n => { const b = await get(`vendor/${n}-relaxed.wasm`); return WebAssembly.validate(b) ? b : get(`vendor/${n}.wasm`); };

const stopped = () => Object.assign(new Error("中止しました"), { aborted: true });

export class Asr {
  async load(onProgress, signal) {
    const g = (this.gen ??= 0);
    if (!this.model) {
      const pair = await fetchModels(["asr", "vad"], (got, total) => {
        if (g !== this.gen) throw stopped();
        onProgress?.(got, total);
      }, { signal });
      if (g !== this.gen) throw stopped();
      [this.model, this.vad] = pair;
    }
    if (!this.w) await this.start(self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1);
  }
  async start(threads) {
    this.stop();
    const w = (this.w = new Worker(new URL("../workers/asr.js", import.meta.url)));
    try {
      const [wasm, mt] = await Promise.all([pick("tinyasr"), threads > 1 ? pick("tinyasr-mt") : null]);
      if (this.w !== w) throw stopped(); // 取得中に中止された
      this.threads = (await this.call({ type: "init", wasm, mt, threads, model: this.model, vad: this.vad }, "ready", 60000)).threads;
    } catch (e) {
      w.terminate(); if (this.w === w) this.w = null;
      if (e.inside) { this.model = this.vad = null; await forgetModels(["asr", "vad"]); } throw e;
    }
  }
  stop() { this.gen = (this.gen || 0) + 1; this.w?.terminate(); this.w = null; this.cancel?.(); }
  async finish() {
    this.stop();
    const g = this.gen;
    // 次回もダウンロードせずに読めるときだけ、展開済みのモデルを手放す。
    if (await modelSize(["asr", "vad"]) === 0 && g === this.gen) this.model = this.vad = null;
  }
  call(msg, want, ms) {
    const w = this.w;
    return new Promise((ok, ng) => {
      const end = f => v => { cancelTimer(); if (this.w === w) this.cancel = null; f(v); }, yes = end(ok), no = end(ng);
      const cancelTimer = watch(ms, () => no(new Error("認識が応答しなくなりました")));
      this.cancel = () => no(stopped());
      w.onmessage = ({ data: m }) => (m.type === want ? yes(m) : m.type === "error" && no(Object.assign(new Error(m.text), { inside: true })));
      w.onerror = e => no(new Error(e.message || "認識ワーカーが停止しました"));
      w.postMessage(msg, msg.pcm ? [msg.pcm.buffer] : []);
    });
  }
  async piece(pcm, a, b, id) { // [a, b) を認識し、時刻を録音の先頭からの秒に直す
    let lead = 0, r;
    const go = () => { const p = piece(pcm, a, b); lead = p.lead; return this.call({ type: "piece", pcm: p.x }, "result", 30000 + ((b - a) / RATE) * 5000); };
    try { if (!this.w) await this.start(1); r = await go(); } catch (e) { // 並列版が止まったら 1 スレッドで同じ塊からやり直す
      if (e.aborted) throw e;
      console.warn("認識をやり直します:", e);
      try { await this.start(1); r = await go(); this.bad = 0; } catch (e2) { // それでもだめな塊は飛ばして先へ進む。続けて失敗するなら諦める
        this.w?.terminate(); this.w = null; if (e2.aborted || (this.bad = (this.bad || 0) + 1) >= 3) throw e2;
        console.warn("認識できない区間を飛ばします:", a / RATE, b / RATE, e2); this.skipped.push([a / RATE, b / RATE]); return [];
      }
    }
    this.heap = r.heap; const o = a / RATE - lead, fit = t => Math.min(b / RATE, Math.max(a / RATE, o + t));
    return r.words.map(w => ({ text: w.text, start: fit(w.start), end: fit(w.end), join: !!w.join, piece: id }));
  }
  /** onWords(words, 済んだ割合, 再開位置): words は {text, start, end, join, piece}。時刻は録音の先頭からの秒 */
  async run(pcm, onWords, { recover = true, resume = {} } = {}) {
    let { id = 0, last = 0, level = null } = resume; this.recovered = 0; this.skipped = []; this.bad = 0;
    // from〜to 秒に声があるのに文字がなければ、そこだけ認識し直す。何か出たら残りの隙間も同じように調べる
    // room: 調べてよい長さの上限。毎回 0.3 秒以上短くするので必ず終わる(時刻が端に寄ると同じ区間を繰り返すため)
    const fill = async (from, to, room = Infinity) => {
      if (to - from > room) return [];
      const g = recover && missed(pcm, from, to, level); if (!g) return [];
      const ws = await this.piece(pcm, ...g, id++); if (filler(ws.map(w => w.text).join(""))) return []; // 雑音は「うん。うんうん。」になりやすい
      this.recovered++; return weave(ws, from, to, Math.min(room, to - from) - 0.3);
    };
    const weave = async (ws, from, to, room) => {
      const out = [];
      for (const w of ws) { if (w.start - from >= MIN_GAP) out.push(...await fill(from, w.start, room)); out.push(w); from = Math.max(from, w.end); }
      if (to - from >= MIN_GAP) out.push(...await fill(from, to, room));
      return out;
    };
    for (const [a, b] of split(pcm, resume.offset)) {
      const ws = await this.piece(pcm, a, b, id++), end = b / RATE; level = voiceLevel(pcm, ws) ?? level;
      // 塊の終わりの隙間は次の塊の頭とまとめて調べる。長く空いたら待たずに調べる
      const tail = ws.length ? ws.at(-1).end : last, now = b === pcm.length || end - tail > 6, out = await weave(ws, last, now ? end : tail);
      last = now ? end : tail; onWords(out, b / pcm.length, { offset: b, id, last, level });
    }
  }
}
