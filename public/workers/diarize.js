// 話者分離ワーカー: Nemotron 3 Diarization で、10 ms ごとに「どの話者が話しているか」の確率を録音全体について出す。
import * as ort from "../vendor/ort.wasm.min.mjs";
import { CHUNK, DIM, HOP, logmel, MELS, RIGHT, SpeakerCache, SPK, SUB } from "../lib/sortformer.js";
let net; const sigmoid = v => 1 / (1 + Math.exp(-v));

async function run(pcm) {
  const T = Math.floor(pcm.length / HOP), E = Math.ceil(T / SUB), prob = new Float32Array(T * SPK), cache = new SpeakerCache();
  for (let a = 0; a < E; a += CHUNK) { // 27 秒ずつ。先の 3 秒も見せる
    const n = Math.min(CHUNK, E - a), w = Math.min(n + RIGHT, E - a), M = Math.min(w * SUB, T - a * SUB), k = cache.size;
    const r = await net.run({ input_features: new ort.Tensor("float32", logmel(pcm, a * SUB, M), [1, M, MELS]), cached_embeds: new ort.Tensor("float32", cache.embeds(), [1, k, DIM]), attention_mask: new ort.Tensor("int64", new BigInt64Array(k + w).fill(1n), [1, k + w]) });
    const y = r.logits.data, mean = new Float32Array((k + w) * SPK);
    for (let i = 0; i < y.length / SPK; i++) for (let s = 0; s < SPK; s++) mean[Math.floor(i / SUB) * SPK + s] += sigmoid(y[i * SPK + s]) / SUB;
    for (let i = 0; i < Math.min(n * SUB, T - a * SUB); i++) for (let s = 0; s < SPK; s++) prob[(a * SUB + i) * SPK + s] = sigmoid(y[(k * SUB + i) * SPK + s]);
    cache.update(mean, r.chunk_embeds.data, n, r.silence_embeds.data.slice());
    postMessage({ type: "progress", done: (a + n) / E });
  }
  return { prob, frames: T };
}

onmessage = async ({ data: m }) => {
  try {
    if (m.type === "init") {
      ort.env.wasm.wasmBinary = new Uint8Array(m.wasm);
      ort.env.wasm.wasmPaths = new URL("../vendor/", import.meta.url).href; ort.env.wasm.numThreads = m.threads;
      // 重みの名前 model_q4.onnx_data は、モデルの中に書かれている参照先の名前
      net = await ort.InferenceSession.create(m.graph, { executionProviders: ["wasm"], externalData: [{ path: "model_q4.onnx_data", data: m.weights }], enableCpuMemArena: false, enableMemPattern: false });
      postMessage({ type: "ready" });
    } else { const r = await run(m.pcm); postMessage({ type: "result", ...r }, [r.prob.buffer]); }
  } catch (e) { postMessage({ type: "error", text: String(e?.message || e) }); }
};
