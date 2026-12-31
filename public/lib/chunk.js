// 音声を静かな位置で区切る。tinyasr は 20 秒を超える塊を自分で切るときに日本語の文を落とすことがあるため、
// 先に 6〜12 秒へ分け、前後に無音を足して 1 つずつ独立に認識させる。19 秒以下の録音は切らない。
const RATE = 16000, HOP = 320; // 20 ms
export const PAD = 0.3; // 足す無音 (秒)

/** @returns {[number, number][]} サンプル位置の範囲。隙間も重なりもなく全体を覆う。 */
export function split(pcm, offset = 0) {
  if (offset >= pcm.length) return [];
  const n = Math.ceil(pcm.length / HOP); if (n <= 950) return [[offset, pcm.length]];
  const sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { let e = 0; for (let j = i * HOP, z = Math.min(pcm.length, j + HOP); j < z; j++) { const v = pcm[j] / 32768; e += v * v; } sum[i + 1] = sum[i] + e; }
  const db = (i, r) => 10 * Math.log10((sum[i + r] - sum[i - r]) / (2 * r * HOP) + 1e-12), out = [];
  // 再圧縮で静かな場所が変わっても、保存済みの境目までは切り直さない。
  let a = Math.ceil(offset / HOP);
  while (n - a > 600) {
    let b = a + 500, best = Infinity;
    // 前後 80 ms と 200 ms の静かさ。10 秒に近いほどわずかに優先
    for (let i = a + 300; i <= Math.min(a + 600, n - 150); i++) { const c = 0.7 * db(i, 4) + 0.3 * db(i, 10) + Math.abs(i - a - 500) * 0.004; if (c < best) { b = i; best = c; } }
    out.push([offset, b * HOP]); a = b; offset = b * HOP;
  }
  out.push([offset, pcm.length]);
  return out;
}

/** 認識に渡す波形。区切った塊には前後に無音を足す。@returns {{ x: Float32Array, lead: number }} lead: 足した先頭の秒数 */
export function piece(pcm, a, b) {
  const p = a === 0 && b === pcm.length ? 0 : PAD * RATE, x = new Float32Array(b - a + 2 * p);
  for (let i = a; i < b; i++) x[p + i - a] = pcm[i] / 32768;
  return { x, lead: p / RATE };
}
