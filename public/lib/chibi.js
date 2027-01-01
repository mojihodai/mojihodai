// 20 ms ごとの音量から、静かな間で離れた声を探す。
const HOP = 320;
function quantile(values, p) {
  const sorted = values.slice().sort();
  return sorted[Math.floor(p * sorted.length)];
}

function islands(x) {
  const d = new Float64Array(Math.ceil(x.length / HOP));
  for (let i = 0; i < d.length; i++) {
    let energy = 0;
    for (let j = i * HOP, z = Math.min(x.length, j + HOP); j < z; j++) energy += x[j] * x[j];
    d[i] = 10 * Math.log10(energy / HOP + 1e-12);
  }
  const real = d.filter(v => v > -100);
  if (!real.length) return [];
  const threshold = Math.max(-62, Math.min(quantile(real, 0.1) + 10, quantile(real, 0.95) - 12));
  const spans = [];
  for (let i = 0; i < d.length; i++) {
    if (d[i] <= threshold) continue;
    const prev = spans.at(-1);
    if (!prev || i - prev.b >= 10) spans.push({ a: i, b: i + 1 });
    else prev.b = i + 1;
  }
  return spans.filter(s => s.b - s.a >= 5).map(({ a, b }) => ({ a, b, db: quantile(d.subarray(a, b), 0.8) }));
}

// 小さい声を一番大きい声の 6 dB 下まで、最大 24 dB 持ち上げる。原音は変えない。
export function level(x, cap = 24, keep = 6) {
  const spans = islands(x);
  if (spans.length < 2) return x;
  const top = Math.max(...spans.map(s => s.db)), gain = spans.map(s => Math.min(cap, Math.max(0, top - keep - s.db)));
  if (!gain.some(v => v >= 3)) return x;
  const y = new Float32Array(x.length), f = new Float64Array(Math.ceil(x.length / HOP) + 1);
  for (let i = 0, k = 0; i < f.length; i++) {
    while (k + 1 < spans.length && i > (spans[k].b + spans[k + 1].a) / 2) k++;
    f[i] = gain[k];
  }
  for (let j = 0; j < x.length; j++) {
    const i = Math.floor(j / HOP), t = (j % HOP) / HOP, v = f[i] + (f[i + 1] - f[i]) * t;
    y[j] = Math.max(-1, Math.min(1, x[j] * 10 ** (v / 20)));
  }
  return y;
}

const punctuation = /^[\p{P}\p{Z}\s]$/u;
// 発火時刻から文字の範囲を推定する。前後に足した無音は Asr.piece で引く。
export function toWords(result, duration, vad) {
  const words = result.chars.map(({ text }) => ({ text, start: 0, end: 0, join: true }));
  const fit = t => Math.max(0, Math.min(duration, t)), groups = [];
  for (const [i, c] of result.chars.entries()) {
    if (punctuation.test(c.text)) continue;
    const prev = groups.at(-1);
    if (prev && prev.token === c.tokenIndex) prev.ids.push(i);
    else groups.push({ ids: [i], token: c.tokenIndex, fire: c.fire, start: fit(c.fire - 0.2) });
  }
  for (const [j, g] of groups.entries()) {
    const limit = groups[j + 1]?.start ?? duration;
    let end = Math.min(limit, fit(g.fire + 0.07));
    if (vad && limit > end) {
      // 終端の前後 120 ms に限り、声が途切れた時刻に合わせる。
      let best = 0.121, edge = end;
      for (let i = Math.max(1, Math.floor((end - 0.12) / 0.04)); i < vad.length && i * 0.04 <= end + 0.12; i++) {
        const t = i * 0.04;
        if (vad[i - 1] && !vad[i] && t > g.start && Math.abs(t - end) < best) {
          best = Math.abs(t - end);
          edge = Math.min(t, limit);
        }
      }
      end = edge;
    }
    // フィラーなど、同じトークンから出た複数の字で区間を等分する。
    const at = n => g.start + (end - g.start) * (n / g.ids.length);
    g.ids.forEach((id, k) => {
      words[id].start = at(k);
      words[id].end = k + 1 === g.ids.length ? end : at(k + 1);
    });
  }
  let last = groups[0]?.start ?? fit((result.chars[0]?.fire ?? 0) - 0.2);
  for (const w of words) {
    if (punctuation.test(w.text)) w.start = w.end = last;
    else last = w.end;
  }
  return words;
}

// fillers:false で表示から外れたトークンも発話済み。境界だけを抜け探しに渡す。
export function recognized(result, duration, vad) {
  const { indices, events } = result;
  const chars = Array.from(result.text, (text, i) => {
    const tokenIndex = indices[i], [fire] = events[tokenIndex];
    return { text, tokenIndex, fire };
  });
  const words = toWords({ chars }, duration, vad), shown = new Set(indices);
  if (shown.size === events.length) return words;
  for (const [i, [fire]] of events.entries()) {
    if (shown.has(i)) continue;
    words.push({ text: "", start: Math.min(duration, Math.max(0, fire - 0.2)), end: Math.min(duration, fire + 0.07) });
  }
  return words.sort((a, b) => a.start - b.start);
}
