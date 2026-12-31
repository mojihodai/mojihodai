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
  const need = MIN_VOICE * RATE / HOP;
  let voice = 0; for (let i = s; i < z; i++) if (d[i] > min) voice++;
  if (voice < need && (level === null || !softVoice(d, s, z, need))) return null;
  return [(a + s) * HOP, (a + z) * HOP];
}

// 小さな声も拾う。上位20枠の最小値が -55 dB と「下位10%点 + 12 dB」を両方超えるか。
// その値との差が12 dBを超える静かな枠を数えれば、長い空白でも全体を並べ替えずに済む。
function softVoice(d, s, z, need) {
  const top = new Float64Array(need).fill(-55);
  for (let i = s; i < z; i++) {
    if (d[i] <= top[0]) continue;
    let j = 0;
    while (j + 1 < need && top[j + 1] < d[i]) { top[j] = top[j + 1]; j++; }
    top[j] = d[i];
  }
  if (top[0] <= -55) return false;
  let quiet = 0;
  for (let i = s; i < z; i++) if (d[i] + 12 < top[0]) quiet++;
  return quiet > Math.floor((z - s) / 10);
}

/** 文字がない、または「うん」「えー」などだけか */
export const filler = text => /^[うんえあおーっ。、?？!！\s]*$/.test(text);
