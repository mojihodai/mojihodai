import { boundary, complex } from "./edit.js";
import { risky } from "./export.js";
import { textOf } from "./transcript.js";

const header = "間違って出る言葉,正しい表記";
const heading = /^(?:間違って出る言葉|誤り|誤表記|置換前|置き換え前|from)$/i;
const target = /^(?:正しい表記|正しい言葉|正しい|正解|正|修正後|置換後|置き換え後|to)$/i;
const formula = { test: s => s.startsWith("'") || risky(s) };
const quote = s => '"' + (formula.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';

export function toCsv(rules) {
  return "\ufeff" + header + "\r\n" + rules.map(r => quote(r.from) + "," + quote(r.to) + "\r\n").join("");
}

// 先に引用符つきの行を読む。通常の貼り付けでは「甲,乙=丙」の左欄はそのままにする。
function fields(line, exported) {
  const csv = line.match(/^\s*("(?:[^"]|"")*"|[^",]*)\s*,\s*("(?:[^"]|"")*"|[^",]*)\s*$/);
  if (csv && (csv[1].startsWith('"') || csv[2].startsWith('"'))) {
    return csv.slice(1).map(x => {
      if (!x.startsWith('"')) return x.trim();
      const value = x.slice(1, -1).replace(/""/g, '"');
      return exported && value.startsWith("'") && formula.test(value.slice(1)) ? value.slice(1) : value;
    });
  }
  const sep = line.match(/\t/) || line.match(/->|=>|[=＝→⇒]/);
  if (sep) return [line.slice(0, sep.index).trim(), line.slice(sep.index + sep[0].length).trim()];
  return csv?.slice(1).map(x => x.trim());
}

export function parseRules(src) {
  const rules = [], bad = [];
  let exported = false;
  for (const raw of src.replace(/^\ufeff/, "").split(/\r\n?|\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    if (raw.trim() === header) { exported = true; continue; }
    const [from, to] = fields(raw, exported) || [];
    if (heading.test(from) && target.test(to) && !(exported && raw.startsWith('"'))) continue;
    if (!from?.trim() || from === to) bad.push(raw);
    else rules.push({ from, to });
  }
  return { rules, bad };
}

// 表の見出しは 1 行目だけで見るので、広めに受け付ける(上の heading / target は旧い辞書のすべての行に当てるので広げない)
const wrongs = /^(?:間違って出る言葉|誤り?|誤表記|間違い|(?:置換|置き換え|変換|訂正|修正)前|before|from)$/i;
const rights = /^(?:正しい表記|正しい言葉|正しい|正解|正|(?:置換|置き換え|変換|訂正|修正)後|after|to)$/i;
const blank = s => !s?.trim();

/**
 * CSV か表計算の貼り付けを読む。csv は CSV ファイル、sep は区切りが分かっているとき。
 * head は 1 行目を見出しとして除くか(省略すると見出しの言葉で判断)、swap は左右を入れ替えるか。
 * 表の形でなければ「リアクト=React」の書き方として読む。
 * bad は登録できない行の元の文字、cut は引用符が閉じていないので、最後の bad から後を読めなかったこと。
 */
export function readTable(src, { csv = false, sep, head, swap = false } = {}) {
  const text = src.replace(/^\ufeff/, ""), rules = [], bad = [], got = { table: true, head: false, sep, rules, bad, cut: false };
  const take = (pair, raw, broken) => {
    const [from, to] = (swap ? pair.toReversed() : pair).map(s => (blank(s) ? "" : s)); // 空白だけのセルは空欄と同じ
    if (broken || pair.length < 2 || !from || from === to || /[\r\n]/.test(from + to)) bad.push(raw); else rules.push({ from, to });
  };
  const read = c => { const all = records(text, c).filter(r => r.broken || !r.cells.every(blank)); return { c, all, n: text.includes(c) ? all.filter(r => r.broken || r.cells.length > 1).length : 0 }; };
  let use = sep ? read(sep) : [read("\t"), read(",")].reduce((t, c) => (c.n > t.n || (csv && c.n && c.n === t.n) ? c : t)); // 引用符の外にある区切りの多い方
  if (!sep && (csv || use.c === "\t" ? use.n * 2 < use.all.length || !use.n : use.n < use.all.length)) {
    const r = parseRules(text); bad.push(...r.bad); for (const { from, to } of r.rules) take([from, to], `${from}=${to}`); return { ...got, table: false };
  }
  const { all } = use, [a = "", b = ""] = all[0]?.cells || [], back = rights.test(a) && wrongs.test(b), own = `${a},${b}` === header;
  got.sep = use.c; got.head = head ?? (back || (wrongs.test(a) && rights.test(b))); if (got.head) all.shift(); if (back && got.head) swap = !swap; // 見出しが「正しい表記, 間違い」の順なら、列も逆
  for (const { cells, raw, broken, cut } of all) { // 3 列目から先(読み仮名やメモ)は使わない
    take(cells.slice(0, 2).map(c => (own && c.startsWith("'") && formula.test(c.slice(1)) ? c.slice(1) : c)), raw, broken); got.cut ||= !!cut;
  }
  return got;
}
/** 引用符の中の区切りと改行を守って、行ごとのセルに分ける。引用符が崩れていたら、別の行と取り違えないように全体を 1 つの broken にする */
function records(s, sep) {
  const out = []; let i = 0; const eol = () => { while (i < s.length && s[i] !== "\r" && s[i] !== "\n") i++; };
  while (i < s.length) {
    const begin = i, cells = []; let broken = false, cut = false;
    for (;;) {
      let j = i; while (s[j] === " ") j++;
      if (s[j] === '"') {
        let cell = "", open = true; i = j + 1;
        while (open) { const q = s.indexOf('"', i); if (q < 0) { cut = true; break; } cell += s.slice(i, q); i = q + 1; if (s[i] === '"') { cell += '"'; i++; } else open = false; }
        if (cut) { i = s.length; break; }
        while (s[i] === " ") i++; cells.push(cell); if (i < s.length && s[i] !== sep && s[i] !== "\r" && s[i] !== "\n") { broken = true; eol(); break; }
      } else { const from = i; while (i < s.length && s[i] !== sep && s[i] !== "\r" && s[i] !== "\n") i++; cells.push(s.slice(from, i).trim()); }
      if (s[i] !== sep) break; i++;
    }
    out.push({ cells, raw: s.slice(begin, i), broken: broken || cut, cut }); if (s[i] === "\r" && s[i + 1] === "\n") i++; i++;
  }
  return out;
}

export function splitFrom(text) {
  // 桁区切りと、英字の略記・日付・パスに使われるスラッシュは残す。
  return text.split(/、|(?<![0-9０-９])[,，]|[,，](?![0-9０-９]{3}(?![0-9０-９]))|(?:\s+\/\s+)|(?<=[\p{sc=Han}ぁ-んァ-ヶー])\/(?=[\p{sc=Han}ぁ-んァ-ヶー])/u)
    .map(s => s.trim()).filter(Boolean);
}

export function mergeRules(old, add) {
  const byFrom = new Map(old.map(r => [fold(r.from), r]));
  let added = 0, updated = 0;
  for (const [from, r] of new Map(add.map(r => [fold(r.from), r]))) {
    if (!byFrom.has(from)) added++;
    else if (byFrom.get(from).to !== r.to) updated++;
    byFrom.set(from, r);
  }
  return { rules: [...byFrom.values()], added, updated };
}

// UTF-16 の位置が変わらない全角 ASCII と英字の大小だけを揃える。
const fold = text => text.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  .replace(/[A-Z]/g, c => c.toLowerCase());
/** 同じ言葉とみなす規則は同じ値になる */
export const keyOf = from => fold(from);
const latin = c => !!c && /[a-z0-9]/.test(c);

export function compile(rules) {
  const root = new Map();
  rules.forEach(({ from, to }, rule) => {
    if (!from || from === to) return;
    let node = root;
    for (const c of fold(from)) {
      if (!node.has(c)) node.set(c, new Map());
      node = node.get(c);
    }
    if (node.rule === undefined) node.rule = rule;
  });
  return { root, rules };
}

/** すでに直した形になっているか。「売上→売上高」を 2 度当てて「売上高高」にしない */
function already(text, start, { from, to }, length) {
  if (text.slice(start, start + length) === to) return true;
  const t = fold(to), f = fold(from); if (t === f) return false; // 大文字小文字や全角だけを直す規則
  for (let k = t.indexOf(f); k >= 0; k = t.indexOf(f, k + 1)) if (start >= k && fold(text.slice(start - k, start - k + to.length)) === t) return true;
  return false;
}

export function matches(text, { root, rules }) {
  const found = [], t = fold(text);
  const fine = complex(text) ? i => boundary(text, i) === i : () => true; // 濁点や絵文字の途中では区切らない
  for (let start = 0; start < t.length;) {
    const step = t.codePointAt(start) > 0xffff ? 2 : 1;
    let node = root, best;
    if (!(latin(t[start - 1]) && latin(t[start])) && fine(start)) {
      for (let end = start; end < t.length;) {
        const c = String.fromCodePoint(t.codePointAt(end));
        node = node.get(c);
        if (!node) break;
        end += c.length;
        if (node.rule !== undefined && !(latin(t[end - 1]) && latin(t[end])) && fine(end)) {
          best = { start, end, rule: node.rule };
        }
      }
    }
    if (best && !already(text, start, rules[best.rule], best.end - start)) found.push(best);
    start = best ? best.end : start + step;
  }
  return found;
}

// 元の文字位置を一度だけ走査し、一致した箇所の時間だけを置き換え後の文字に配る。
function replaceWords(s, found, rules) {
  const chars = [];
  let pos = 0;
  for (const w of s.words) {
    const letters = [...w.text].filter(c => !/\s/.test(c)), d = (w.end - w.start) / letters.length;
    letters.forEach((text, i) => {
      while (/\s/.test(s.text[pos])) pos++;
      chars.push({ pos, text, start: w.start + d * i, end: i + 1 === letters.length ? w.end : w.start + d * (i + 1) });
      pos += text.length;
    });
  }
  const words = [];
  let space = false, k = 0, cursor = 0;
  function append(text, start, end) {
    if (/\s/.test(text)) { space = true; return; }
    words.push({ text, start, end, join: !space, space });
    space = false;
  }
  function copyTo(limit) {
    while (k < chars.length && chars[k].pos < limit) {
      const c = chars[k++];
      if (cursor < c.pos) space = true;
      append(c.text, c.start, c.end);
      cursor = c.pos + c.text.length;
    }
    if (cursor < limit) space = true;
    cursor = limit;
  }
  for (const { start, end, rule } of found) {
    copyTo(start);
    const first = k;
    while (k < chars.length && chars[k].pos < end) k++;
    const a = chars[first]?.start ?? s.end, b = k === first ? a : chars[k - 1].end;
    const to = rules[rule].to, n = [...to].filter(c => !/\s/.test(c)).length;
    const d = Math.max(0, b - a) / (n || 1);
    let j = 0;
    for (const c of to) {
      append(c, a + j * d, j + 1 === n ? b : a + (j + 1) * d);
      if (!/\s/.test(c)) j++;
    }
    cursor = end;
  }
  copyTo(s.text.length);
  const text = textOf(words);
  return text === s.text ? s : { ...s, text, words };
}

export function applyRules(ss, compiled, ranges) {
  const out = [], hits = new Map();
  let count = 0;
  for (const [i, s] of ss.entries()) {
    const found = matches(s.text, compiled);
    if (!found.length) { out.push(s); continue; }
    for (const { rule, start, end } of found) {
      hits.set(rule, (hits.get(rule) || 0) + 1);
      ranges?.push({ i, start, end, rule });
    }
    count += found.length;
    const next = replaceWords(s, found, compiled.rules);
    if (next.text) out.push(next);
  }
  return { ss: out, count, hits };
}

function group(c) {
  if (!c) return 0;
  if (/[\p{sc=Katakana}ー]/u.test(c)) return 1;
  if (/[\p{sc=Han}々]/u.test(c)) return 2;
  if (/[a-zA-Z0-9ａ-ｚＡ-Ｚ０-９]/.test(c)) return 3;
  return 0;
}

export function suggest(before, after) {
  const x = [...before], y = [...after];
  let a = 0, b = 0;
  while (a < x.length && x[a] === y[a]) a++;
  while (a + b < Math.min(x.length, y.length) && x.at(-1 - b) === y.at(-1 - b)) b++;
  const left = x.slice(a, x.length - b), right = y.slice(a, y.length - b);
  if (!left.length || !right.length || Math.max(left.length, right.length) > 12) return null;
  // 差分の内側に共通部分がある場合は離れた修正とみなし、隣り合う文字の入れ替えは許す。
  if (left.slice(1, -1).some(c => right.slice(1, -1).includes(c))) return null;
  const same = (u, v) => group(u) && group(u) === group(v);
  while (a && (same(x[a - 1], x[a]) || same(y[a - 1], y[a]))) a--;
  while (b && (same(x.at(-b - 1), x.at(-b)) || same(y.at(-b - 1), y.at(-b)))) b--;
  const from = x.slice(a, x.length - b).join(""), to = y.slice(a, y.length - b).join("");
  if ([...from].length < 2 || Math.max([...from].length, [...to].length) > 12 ||
      ![...from].some(group) || /[\s、。！？]/.test(from + to)) return null;
  return { from, to };
}
