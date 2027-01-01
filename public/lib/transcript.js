// 認識結果(1 文字ごとの時刻つき)と話者区間から、文と段落を組み立てる。
import { addressContinues, caseWords } from "./case.js";

const END = /[。？！?!]$/, LATIN = /[A-Za-z0-9]$/;

const breaks = (prev, w) => END.test(prev.text) || w.start - prev.end > 1.5;
export const textOf = ws => ws.reduce((s, w) => s + (s && (w.space || (!w.join && LATIN.test(s) && /^[A-Za-z0-9]/.test(w.text))) ? " " : "") + w.text, "");
const clean = ws => ws.filter(w => w.text.trim()).map(w => ({ ...w, text: w.text.trim() }));

/** 1 語ごとに、時刻が最も重なる話者(なければ 1 秒以内で最も近い話者、-1 は不明) */
export function assign(words, turns) {
  const ts = [...turns].sort((a, b) => a.start - b.start); let from = 0;
  const longest = ts.reduce((m, t) => Math.max(m, t.end - t.start), 0);
  return words.map(w => {
    const a = w.start - 0.1, b = Math.max(w.end, w.start + 0.05) + 0.1; let best = -1, score = -1;
    while (from < ts.length && ts[from].start < a - 1 - longest) from++;
    for (let i = from; i < ts.length && ts[i].start < b + 1; i++) {
      const t = ts[i], over = Math.min(b, t.end) - Math.max(a, t.start); // 負なら離れている距離
      if (over > -1 && (best < 0 || over > score)) { score = over; best = t.speaker; }
    }
    return best;
  });
}

/** 語ごとの話者の細かい揺れをならす。1 文の中のごく短い塊は隣に合わせ、替わり目は近くの読点や間に寄せる */
export function smooth(words, sp, { minSec = 0.9, minWords = 2, reach = 4 } = {}) {
  const out = new Array(words.length).fill(-1), len = q => words[q.b - 1].end - words[q.a].start;
  const stop = c => /[、。，,？?！!]$/.test(words[c - 1].text) || words[c].start - words[c - 1].end >= 0.15;
  const inNumber = c => /[0-9.,]$/.test(words[c - 1].text) && /^[0-9.,万億兆千百十]/.test(words[c].text);
  for (let a = 0, b; a < words.length; a = b) {
    b = a + 1; while (b < words.length && !END.test(words[b - 1].text) && words[b].start - words[b - 1].end <= 1.5) b++;
    const runs = []; for (let i = a; i < b; i++) if (sp[i] >= 0) { const l = runs.at(-1); l?.s === sp[i] ? (l.b = i + 1) : runs.push({ s: sp[i], a: i, b: i + 1 }); }
    if (!runs.length) continue;
    for (;;) { // 短い塊を、長い方の隣へまとめる
      const k = runs.findIndex(r => r.b - r.a < minWords || len(r) < minSec); if (k < 0 || runs.length < 2) break;
      const l = runs[k - 1], r = runs[k + 1]; if (l && (!r || len(l) >= len(r))) l.b = runs[k].b; else r.a = runs[k].a; runs.splice(k, 1);
      for (let i = runs.length - 1; i > 0; i--) if (runs[i].s === runs[i - 1].s) { runs[i - 1].b = runs[i].b; runs.splice(i, 1); }
    }
    let from = a;
    runs.forEach((r, k) => {
      let to = b; const next = runs[k + 1];
      if (next) { to = next.a; for (let d = 0; d <= reach; d++) { const c = [next.a - d, next.a + d].find(c => c > from && c < b && stop(c)); if (c) { to = c; break; } } while (to > from + 1 && inNumber(to)) to--; }
      out.fill(r.s, from, to); from = to;
    });
  }
  // 話者が分からない文は前の文、なければ次の文の話者
  for (let i = 1; i < out.length; i++) if (out[i] < 0) out[i] = out[i - 1];
  for (let i = out.length - 2; i >= 0; i--) if (out[i] < 0) out[i] = out[i + 1];
  return out;
}

function sentence(words, speaker, duration) {
  const start = words[0].start, end = Math.min(duration, Math.max(words.at(-1).end, start + 0.1));
  return { start, end, speaker, words, text: textOf(words) };
}

/** @returns {{start, end, speaker, words, text}[]} 1 文ずつ */
export function sentences(raw, turns = null, duration = Infinity) {
  const words = clean(raw), sp = turns ? smooth(words, assign(words, turns)) : words.map(() => -1), out = []; let cur = null;
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (!cur || breaks(prev, w) || sp[i] !== cur.speaker) out.push((cur = { speaker: sp[i], words: [] }));
    cur.words.push(w);
  });
  return out.map(s => sentence(s.words, s.speaker, duration));
}

/** 途中で直した範囲は文を作り直さず、最も長く重なる話者を補う。 */
export function resumeSpeakers(prefix, rest, turns, names) {
  const ts = turns.toSorted((a, b) => a.start - b.start), heard = assign(prefix, ts);
  const votes = new Map(), ids = new Map();
  let from = 0;
  for (const [i, s] of prefix.entries()) {
    while (from < ts.length && ts[from].end <= s.start) from++;
    const times = new Map(); let best = 0;
    for (let j = from; j < ts.length && ts[j].start < s.end; j++) {
      const t = ts[j], overlap = Math.min(s.end, t.end) - Math.max(s.start, t.start);
      if (overlap <= 0) continue;
      const sum = (times.get(t.speaker) || 0) + overlap;
      times.set(t.speaker, sum);
      if (sum > best) { best = sum; heard[i] = t.speaker; }
    }
    if (s.speaker < 0 || heard[i] < 0) continue;
    // 同じ人にまとめた複数の話者は、続きでも同じ番号にする。
    const row = votes.get(heard[i]) || new Map();
    row.set(s.speaker, (row.get(s.speaker) || 0) + best);
    votes.set(heard[i], row);
  }
  for (const [k, row] of votes) ids.set(k, [...row].sort((a, b) => b[1] - a[1])[0][0]);
  const next = names.slice();
  function labeled(s, k) {
    if (k < 0) return s;
    if (!ids.has(k)) ids.set(k, next.push("") - 1);
    return { ...s, speaker: ids.get(k) };
  }
  const ss = prefix.map((s, i) => s.speaker >= 0 ? s : labeled(s, heard[i])).concat(rest.map(s => labeled(s, s.speaker)));
  // 声のない区間は通常の話者分けと同じく、前の文、なければ次の文に合わせる。
  for (let i = 1; i < ss.length; i++) if (ss[i].speaker < 0) ss[i] = { ...ss[i], speaker: ss[i - 1].speaker };
  for (let i = ss.length - 2; i >= 0; i--) if (ss[i].speaker < 0) ss[i] = { ...ss[i], speaker: ss[i + 1].speaker };
  return { ss, names: next };
}

/** 画面と文書用の段落: 同じ話者の続いた文 */
export function paragraphs(ss, { gap = 2, chars = 160 } = {}) {
  const out = []; let n = 0;
  for (const s of ss) { const c = out.at(-1), l = c?.at(-1); if (l && l.speaker === s.speaker && s.start - l.end <= gap && n < chars) { c.push(s); n += s.text.length; } else { out.push([s]); n = s.text.length; } }
  return out;
}

/** 直した文に時刻を付け直す(変わっていない前後はそのまま、直した所は均等割り) */
export function retime(s, text) {
  const cs = []; for (const w of s.words) { const c = [...w.text], d = (w.end - w.start) / c.length; c.forEach((ch, i) => cs.push({ text: ch, start: w.start + d * i, end: w.start + d * (i + 1), join: i > 0 || w.join })); }
  const flat = cs.map(c => c.text), next = [...text]; let a = 0, b = 0;
  // 空白は words にないので、比べる側からも除いて join と space に写す
  const nx = []; next.forEach((ch, i) => { if (!/\s/.test(ch)) { const sp = i > 0 && /\s/.test(next[i - 1]); nx.push({ ch, join: !sp, space: sp }); } });
  while (a < flat.length && a < nx.length && flat[a] === nx[a].ch) a++;
  while (b < flat.length - a && b < nx.length - a && flat[flat.length - 1 - b] === nx[nx.length - 1 - b].ch) b++;
  const mid = nx.slice(a, nx.length - b), t0 = a < cs.length ? cs[a].start : s.end, t1 = b ? cs[cs.length - b].start : s.end, d = Math.max(0, t1 - t0) / (mid.length || 1);
  const made = mid.map((m, i) => ({ text: m.ch, start: t0 + d * i, end: t0 + d * (i + 1), join: m.join }));
  const words = [...cs.slice(0, a), ...made, ...cs.slice(cs.length - b)].map((w, i) => ({ ...w, join: nx[i].join, space: nx[i].space }));
  // 差し込む時間がほとんどなければ、文全体を均等に割り直す
  if (mid.length && d < 0.02) { const e = Math.max(0.1, s.end - s.start) / words.length; words.forEach((w, i) => { w.start = s.start + e * i; w.end = w.start + e; }); }
  return { ...s, words, text: text.trim() };
}

// 辞書は文ごとに一度だけ当てる。次の塊とつながり得る末尾の1文だけ、置き換え前の語から作り直す。
// 末尾が辞書で丸ごと消える場合もあるので、戻る位置は置き換え後の文数で覚える。
export function appendWords(ss, tail, words, apply, duration = Infinity) {
  const raw = tail ? tail.words.concat(words) : words;
  // 旧版の途中記録には fixed がない。保存済みの部分の表記は触らない。
  const fixed = tail ? tail.fixed ?? tail.words.length : 0;
  const next = [];
  let start = 0, prev, inAddress = tail?.inAddress ?? false;
  function add(end) {
    const group = raw.slice(start, end);
    next.push(sentence(clean(caseWords(group, fixed - start, inAddress)), -1, duration));
  }
  // 空白も英文の手がかりなので、clean で除く前の文を使う。
  for (const [i, w] of raw.entries()) {
    if (!w.text.trim()) continue;
    if (prev && breaks(prev, w)) {
      add(i);
      inAddress = addressContinues(next.at(-1).text, inAddress);
      start = i;
    }
    prev = w;
  }
  if (prev) add(raw.length);
  const last = next.at(-1), open = last && !END.test(last.words.at(-1).text);
  if (open) next.pop();
  const out = (tail ? ss.slice(0, tail.at) : ss).concat(apply(next));
  if (!open) {
    const query = last && addressContinues(last.text, inAddress);
    return { ss: out, tail: query ? { at: out.length, words: [], fixed: 0, inAddress: true } : null };
  }
  return { ss: out.concat(apply([last])), tail: { at: out.length, words: raw.slice(start), fixed: Math.max(0, fixed - start), inAddress } };
}
