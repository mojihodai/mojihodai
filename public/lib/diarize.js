import { watch } from "./timeout.js";
import { fetchModels, forgetModels } from "./models.js";
import { segments } from "./sortformer.js";
const names = ["diar", "diarGraph", "ort"];
const parallel = () => self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
export class Diarizer {
  async separate(pcm, loading, progress, signal) {
    const threads = parallel();
    const go = async n => {
      await this.load(loading, signal, n);
      progress(0); await this.run(pcm, progress);
    };
    try { await go(threads); } catch (e) {
      if (threads === 1 || !e.worker || e.aborted || signal?.aborted) throw e;
      // キャッシュも途中までの推論に依存するので、1 スレッドで先頭からやり直す
      console.warn("話者分けをやり直します:", e);
      await go(1);
    }
  }
  async load(onProgress, signal, threads = parallel()) {
    const g = (this.gen ??= 0);
    if (this.w) return;
    const alive = () => { if (g !== this.gen) throw Object.assign(new Error("中止しました"), { aborted: true }); };
    const [weights, graph, wasm] = await fetchModels(names, (got, total) => { alive(); onProgress?.(got, total); }, { signal });
    alive();
    this.w = new Worker(new URL("../workers/diarize.js", import.meta.url), { type: "module" });
    try { await this.call({ type: "init", graph, weights, wasm, threads }, "ready"); } catch (e) { if (e.inside && threads === 1) await forgetModels(names); throw e; }
  }
  stop() { this.gen = (this.gen || 0) + 1; this.w?.terminate(); this.w = null; this.cancel?.(); }
  call(msg, want, onProgress) { // 失敗したワーカーは捨て、次に作り直す
    const w = this.w; let cancelTimer;
    return new Promise((ok, ng) => {
      // 27 秒分ごとに更新する。遅い端末でも録音全体の長さでは打ち切らない
      const reset = () => { cancelTimer?.(); cancelTimer = watch(180000, () => ng(new Error("話者分離が応答しなくなりました"))); }; reset();
      this.cancel = () => ng(Object.assign(new Error("中止しました"), { aborted: true }));
      w.onmessage = ({ data: m }) => { if (m.type === "progress") { reset(); onProgress?.(m.done); } else if (m.type === want) ok(m); else ng(Object.assign(new Error(m.text), { inside: true })); };
      w.onerror = e => ng(new Error(e.message || "話者分離を起動できませんでした"));
      w.postMessage(msg, msg.weights ? [msg.weights, msg.graph, msg.wasm] : []);
    }).finally(() => { cancelTimer(); if (this.w === w) this.cancel = null; }).catch(e => { w.terminate(); if (this.w === w) this.w = null; throw Object.assign(e, { worker: true }); });
  }
  /** 録音全体を調べて結果を覚えておく。話者の区間は turns() で取り出す */
  async run(pcm, onProgress) { this.result = null; this.result = await this.call({ type: "run", pcm }, "result", onProgress); this.stop(); } // 終わったらメモリを返す
  /** max: 人数の上限(0 は自動)。@returns {{turns: {start, end, speaker}[], speakers: number}} */
  turns(max = 0) { return segments(this.result.prob, this.result.frames, { count: max }); }
}
