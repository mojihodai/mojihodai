// 認識の抜けを探す。話者が変わる所などで、声があるのに 1 文まるごと出ないことがある。
// 単語の間が空いていて音量もある区間を返し、呼び出し側がそこだけ認識し直す。
const RATE = 16000, HOP = 320; // 20 ms
export const MIN_GAP = 1, MIN_VOICE = 0.4; // 秒

const db = (pcm, i) => { let e = 0; for (let j = i * HOP, z = Math.min(pcm.length, j + HOP); j < z; j++) { const v = pcm[j] / 32768; e += v * v; } return 10 * Math.log10(e / HOP + 1e-12); };

/** 認識できた単語の区間の音量 (dB)。words の時刻は秒 */
export function voiceLevel(pcm, words) {
  const v = []; for (const w of words) for (let i = Math.floor(w.start * RATE / HOP); i <= w.end * RATE / HOP && i * HOP < pcm.length; i++) v.push(db(pcm, i));
  return v.length ? v.sort((a, b) => a - b)[v.length >> 1] : null;
}

/** from〜to (秒) に取りこぼした声がありそうなら、認識し直す範囲 [a, b) をサンプル位置で返す */
export function missed(pcm, from, to, level = null) {
  if (to - from < MIN_GAP) return null;
  const a = Math.ceil(from * RATE / HOP), b = Math.min(Math.floor(to * RATE / HOP), Math.floor(pcm.length / HOP)), d = [];
  for (let i = a; i < b; i++) d.push(db(pcm, i));
  if (d.length * HOP < MIN_GAP * RATE * 0.9) return null;
  const min = Math.max(-55, level === null ? -45 : level - 18), quiet = (i, z) => { // 端の 0.6 秒のうち一番静かな所で切る
    let best = i, e = Infinity; for (; i < z; i++) { let s = 0, n = 0; for (let k = Math.max(0, i - 2); k <= Math.min(d.length - 1, i + 2); k++) { s += d[k]; n++; } if (s / n < e) { e = s / n; best = i; } } return best;
  };
  const edge = Math.min(30, d.length >> 2), s = quiet(0, edge), z = quiet(d.length - edge, d.length) + 1;
  let voice = 0; for (let i = s; i < z; i++) if (d[i] > min) voice++;
  return voice * HOP >= MIN_VOICE * RATE ? [(a + s) * HOP, (a + z) * HOP] : null;
}

/** 文字がない、または「うん」「えー」などだけか */
export const filler = text => /^[うんえあおーっ。、?？!！\s]*$/.test(text);
