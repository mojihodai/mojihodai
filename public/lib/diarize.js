import { fetchModels, forgetModels } from "./models.js";
import { segments } from "./sortformer.js";
const names = ["diar", "diarGraph", "ort"];
export class Diarizer {
  async load(onProgress, signal) {
    const g = (this.gen ??= 0);
    if (this.w) return;
    const alive = () => { if (g !== this.gen) throw Object.assign(new Error("中止しました"), { aborted: true }); };
    const [weights, graph, wasm] = await fetchModels(names, (got, total) => { alive(); onProgress?.(got, total); }, { signal });
    alive();
    this.w = new Worker(new URL("../workers/diarize.js", import.meta.url), { type: "module" });
    try { await this.call({ type: "init", graph, weights, wasm, threads: self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1 }, "ready"); } catch (e) { if (e.inside) await forgetModels(names); throw e; }
  }
  stop() { this.gen = (this.gen || 0) + 1; this.w?.terminate(); this.w = null; this.cancel?.(); }
  call(msg, want, onProgress) { // 失敗したワーカーは捨て、次に作り直す
    const w = this.w; let t;
    return new Promise((ok, ng) => {
      const watch = () => { clearTimeout(t); t = setTimeout(() => ng(new Error("話者分離が応答しなくなりました")), 180000); }; watch();
      this.cancel = () => ng(Object.assign(new Error("中止しました"), { aborted: true }));
      w.onmessage = ({ data: m }) => { if (m.type === "progress") { watch(); onProgress?.(m.done); } else if (m.type === want) ok(m); else ng(Object.assign(new Error(m.text), { inside: true })); };
      w.onerror = e => ng(new Error(e.message || "話者分離を起動できませんでした"));
      w.postMessage(msg, msg.weights ? [msg.weights, msg.graph, msg.wasm] : []);
    }).finally(() => { clearTimeout(t); if (this.w === w) this.cancel = null; }).catch(e => { w.terminate(); if (this.w === w) this.w = null; throw e; });
  }
  /** 録音全体を調べて結果を覚えておく。話者の区間は turns() で取り出す */
  async run(pcm, onProgress) { this.result = null; this.result = await this.call({ type: "run", pcm }, "result", onProgress); this.stop(); } // 終わったらメモリを返す
  /** max: 人数の上限(0 は自動)。@returns {{turns: {start, end, speaker}[], speakers: number}} */
  turns(max = 0) { return segments(this.result.prob, this.result.frames, { count: max }); }
}
