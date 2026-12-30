// Nemotron 3 Diarization(streaming Sortformer)の前処理と、録音全体で話者をそろえるための記憶。
// Hugging Face transformers の nemotron3_diarization を JavaScript に移して変更したもの。
// Copyright 2026 The HuggingFace Inc. team. All rights reserved.
// Licensed under the Apache License, Version 2.0.
export const MELS = 128, HOP = 160, SUB = 8, DIM = 512, SPK = 8;
const N = 512, WIN = 400;

const hz = m => (m < 15 ? (m * 200) / 3 : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15))), mel = f => (f < 1000 ? (f * 3) / 200 : 15 + (Math.log(f / 1000) * 27) / Math.log(6.4));
const banks = (() => { // librosa と同じ Slaney 方式
  const top = mel(8000), e = Array.from({ length: MELS + 2 }, (_, i) => hz((top * i) / (MELS + 1)));
  return Array.from({ length: MELS }, (_, b) => { const [l, c, r] = [e[b], e[b + 1], e[b + 2]], w = []; let first = -1; for (let i = 0; i <= N / 2; i++) { const f = (i * 16000) / N, v = Math.min((f - l) / (c - l), (r - f) / (r - c)); if (v > 0) { if (first < 0) first = i; w.push((v * 2) / (r - l)); } else if (first >= 0) break; } return { first: Math.max(0, first), w }; });
})();
const win = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
const cos = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N)), sin = Float64Array.from({ length: N / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / N));
const rev = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 0; b < 9; b++) r |= ((i >> b) & 1) << (8 - b); return r; });

/** 録音全体のうち from コマ目から count コマ分(1 コマ 10 ms)の対数メル。範囲外は無音 */
export function logmel(pcm, from, count) {
  const out = new Float32Array(count * MELS), re = new Float64Array(N), im = new Float64Array(N), at = i => (i < 0 || i >= pcm.length ? 0 : pcm[i] / 32768);
  for (let t = 0; t < count; t++) {
    const o = (from + t) * HOP - WIN / 2; re.fill(0); im.fill(0);
    for (let i = 0; i < WIN; i++) { const p = o + i; re[rev[i + (N - WIN) / 2]] = p < 0 || p >= pcm.length ? 0 : (at(p) - 0.97 * at(p - 1)) * win[i]; }
    for (let s = 2; s <= N; s *= 2) for (let i = 0, h = s / 2, st = N / s; i < N; i += s) for (let k = 0; k < h; k++) { const a = i + k, b = a + h, c = cos[k * st], d = sin[k * st], r = re[b] * c - im[b] * d, q = re[b] * d + im[b] * c; re[b] = re[a] - r; im[b] = im[a] - q; re[a] += r; im[a] += q; }
    for (let b = 0; b < MELS; b++) { const { first, w } = banks[b]; let e = 0; for (let k = 0; k < w.length; k++) { const i = first + k; e += w[k] * (re[i] * re[i] + im[i] * im[i]); } out[t * MELS + b] = Math.log(e + 2 ** -24); }
  }
  return out;
}

const CACHE = 264, FIFO = 40, PERIOD = 300, BUDGET = CACHE / SPK - 1, STRONG = Math.floor(BUDGET * 0.75), WEAK = Math.floor(BUDGET * 1.5), ENOUGH = Math.floor(BUDGET * 0.5), FLOOR = 0.25;
export const CHUNK = 340, RIGHT = 40;

/** 話者ごとの代表的なコマと直近のコマを持ち、次の塊と一緒にモデルへ渡す。コマは {e: 埋め込み, p: 話者ごとの確率} */
export class SpeakerCache {
  constructor() { this.cache = []; this.fifo = []; this.packed = false; }
  get size() { return this.cache.length + this.fifo.length; }
  embeds() { const x = new Float32Array(this.size * DIM); [...this.cache, ...this.fifo].forEach((f, i) => x.set(f.e, i * DIM)); return x; }
  /** probs: 渡した全コマ(記憶+塊)の確率、embeds: 塊の埋め込み、n: 塊のうち先読みを除いたコマ数 */
  update(probs, embeds, n, silence) {
    const nc = this.cache.length, nf = this.fifo.length, p = i => probs.subarray(i * SPK, (i + 1) * SPK);
    const fifo = this.fifo.map((f, i) => ({ e: f.e, p: p(nc + i).slice() })); for (let i = 0; i < n; i++) fifo.push({ e: embeds.slice(i * DIM, (i + 1) * DIM), p: p(nc + nf + i).slice() });
    if (fifo.length > FIFO) {
      const old = this.packed ? this.cache : this.cache.map((f, i) => ({ e: f.e, p: p(i).slice() })), out = Math.min(fifo.length, Math.max(PERIOD, fifo.length - FIFO));
      this.cache = [...old, ...fifo.splice(0, out)];
      if (this.cache.length > CACHE) { this.cache = pack(this.cache, silence); this.packed = true; }
    }
    this.fifo = fifo;
  }
}

function pack(frames, silence) { // 話者ごとに大事なコマを残す
  const n = frames.length, all = [], quiet = { e: silence, p: new Float32Array(SPK) };
  for (let s = 0; s < SPK; s++) {
    const sc = frames.map(({ p }) => { if (p[s] <= 0.5) return -Infinity; let v = Math.log(Math.max(p[s], FLOOR)) - Math.log(Math.max(1 - p[s], FLOOR)) - Math.log(0.5); for (const q of p) v += Math.log(Math.max(1 - q, FLOOR)); return v; });
    if (sc.filter(v => v > 0).length >= ENOUGH) sc.forEach((v, i) => { if (v <= 0) sc[i] = -Infinity; });
    for (let i = CACHE; i < n; i++) sc[i] += 0.05;
    for (const [k, up] of [[STRONG, 2 * Math.LN2], [WEAK, Math.LN2]]) for (const i of sc.map((_, i) => i).sort((a, b) => (sc[b] === sc[a] ? a - b : sc[b] - sc[a])).slice(0, k)) sc[i] += up;
    sc.push(Infinity); sc.forEach((v, i) => all.push([v, s * (n + 1) + i]));
  }
  const top = all.sort((a, b) => (b[0] === a[0] ? a[1] - b[1] : b[0] - a[0])).slice(0, CACHE).map(([v, i]) => (v === -Infinity ? Infinity : i)).sort((a, b) => (a === b ? 0 : a - b));
  return top.map(i => (i === Infinity || i % (n + 1) === n ? quiet : frames[i % (n + 1)]));
}

/** コマごとの確率から発話区間を作る。count を指定したら、よく話した count 人だけにまとめる */
export function segments(prob, T, { count = 0, on = 0.3, minOn = 0.2, minOff = 0.3, minTotal = 1.5 } = {}) {
  const len = new Float64Array(SPK); for (let t = 0; t < T; t++) for (let s = 0; s < SPK; s++) if (prob[t * SPK + s] > on) len[s] += 0.01;
  const rank = [...len.keys()].filter(s => len[s] > 0).sort((a, b) => len[b] - len[a]); let keep = count ? rank.slice(0, count) : rank.filter(s => len[s] >= minTotal); if (!keep.length) keep = rank.filter(s => len[s] >= 0.3).slice(0, 1); if (!keep.length) return { turns: [], speakers: 0 }; keep.sort((a, b) => a - b);
  const act = keep.map(() => new Uint8Array(T));
  for (let t = 0; t < T; t++) {
    let any = false, lost = false; for (let s = 0; s < SPK; s++) if (prob[t * SPK + s] > on) { const k = keep.indexOf(s); if (k < 0) lost = true; else { act[k][t] = 1; any = true; } }
    if (lost && !any) { let b = 0; keep.forEach((s, k) => { if (prob[t * SPK + s] > prob[t * SPK + keep[b]]) b = k; }); act[b][t] = 1; } // 外した話者の声は、残した中で最も近い人へ
  }
  const out = [];
  act.forEach((a, k) => { let c = null; for (let t = 0; t <= T; t++) if (t < T && a[t]) { if (c && (t - c[1]) * 0.01 <= minOff) c[1] = t + 1; else { if (c) out.push(c); c = [t, t + 1, k]; } } if (c) out.push(c); });
  return { turns: out.filter(([a, b]) => (b - a) * 0.01 >= minOn).map(([a, b, k]) => ({ start: a / 100, end: b / 100, speaker: k })).sort((a, b) => a.start - b.start), speakers: keep.length };
}
