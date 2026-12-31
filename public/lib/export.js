import { boundary, complex, cut } from "./edit.js";
import { paragraphs, textOf } from "./transcript.js";
const p2 = n => String(n).padStart(2, "0");
export const clock = t => { t = Math.floor(t); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60; return h ? `${h}:${p2(m)}:${p2(t % 60)}` : `${p2(m)}:${p2(t % 60)}`; };
const stamp = (t, sep) => { const ms = Math.round(t * 1000); return `${p2(Math.floor(ms / 3600000))}:${p2(Math.floor(ms / 60000) % 60)}:${p2(Math.floor(ms / 1000) % 60)}${sep}${String(ms % 1000).padStart(3, "0")}`; };

export const toTxt = (ss, name, { times = true, speakers = true } = {}) => paragraphs(ss).map(p => {
  const head = [times && `[${clock(p[0].start)}]`, speakers && name(p[0].speaker)].filter(Boolean).join(" ");
  return (head ? head + "\n" : "") + p.map(s => s.text).join("");
}).join("\n\n") + "\n";

/** 上限まで入れると語尾だけが残るときは、最後の2枚に分けて載せる。 */
function cueBreak(text, max) {
  const check = complex(text) || /[\uD800-\uDBFF]/.test(text), latin = /[A-Za-z0-9]/;
  let first = 0, middle = 0;
  for (let i = max; i > 0; i--) {
    if (!text.slice(0, i).trim()) break;
    if (latin.test(text[i - 1]) && latin.test(text[i])) continue;
    if (check && boundary(text, i) !== i) continue;
    if (!first) first = i;
    if (text.slice(i).trimStart().length < 4) continue;
    if (i >= max / 3 && /[、，,。！？!?]/.test(text[i - 1])) return i;
    if (text.length - i <= max && (!middle || Math.abs(i - max / 2) < Math.abs(middle - max / 2))) middle = i;
  }
  if (middle && text.slice(first).trimStart().length < 4) return middle;
  return first || boundary(text, max) || boundary(text, max, true);
}

/** 字幕 1 枚は最大 max 文字。単語の途中を切るときは、編集と同じ方法で時刻を分ける。 */
export function cues(ss, max = 36) {
  const out = [];
  for (const s of ss) {
    let rest = { ...s, text: textOf(s.words) };
    while (rest.words.length) {
      const at = rest.text.length > max ? cueBreak(rest.text, max) : rest.text.length;
      const parts = at < rest.text.length && cut(rest, at);
      const words = parts ? parts[0].words : rest.words, start = words[0].start;
      const text = parts ? rest.text.slice(0, at) : rest.text; // 語の間に補った空白も元の文から取る
      out.push({ start, end: Math.max(words.at(-1).end, start + 0.3), speaker: s.speaker, text });
      if (!parts) break;
      rest = { ...parts[1], text: rest.text.slice(at) };
    }
  }
  out.forEach((c, i) => { // 次の字幕と重ねない。同時に始まるときだけ次を少し遅らせる
    const n = out[i + 1]; if (!n) return; if (Math.round(n.start * 1000) <= Math.round(c.start * 1000)) { n.start = c.start + 0.01; n.end = Math.max(n.end, n.start + 0.01); } if (c.end > n.start) c.end = n.start;
  });
  return out;
}
export const toSrt = (ss, name, { speakers = true } = {}) => cues(ss).map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${speakers && name(c.speaker) ? name(c.speaker) + ": " : ""}${c.text}\n`).join("\n");
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const toVtt = (ss, name, { speakers = true } = {}) => "WEBVTT\n\n" + cues(ss).map(c => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${speakers && name(c.speaker) ? `<v ${esc(name(c.speaker))}>` : ""}${esc(c.text)}\n`).join("\n");
/** 表計算が数式と見なす始まり方か。日本語の Excel は全角の記号も数式として扱うことがある */
export const risky = s => /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(s);
const csvq = s => `"${(risky(s) ? "'" + s : s).replace(/"/g, '""')}"`; // 表計算で数式にならないように
export function toCsv(ss, name, { speakers = true } = {}) {
  const header = speakers ? "開始,終了,話者,本文" : "開始,終了,本文";
  const rows = ss.map(s => {
    const row = [stamp(s.start, "."), stamp(s.end, ".")];
    if (speakers) row.push(csvq(name(s.speaker) || ""));
    return [...row, csvq(s.text)].join(",");
  });
  return "\ufeff" + header + "\r\n" + rows.join("\r\n") + "\r\n";
}
export const toJson = (ss, name, { speakers = true } = {}) => JSON.stringify(ss.map(s => ({ start: +s.start.toFixed(2), end: +s.end.toFixed(2), speaker: speakers ? name(s.speaker) || null : undefined, text: s.text })), null, 2) + "\n";

function markdown(text) {
  return text.replace(/\r\n?/g, "\n")
    .replace(/[\\*_`[\]<>|~]|&(?=#?\w+;)/g, "\\$&")
    .replace(/^(\s*)([#\-+]|=(?==*\s*$))/gm, "$1\\$2")
    .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/gm, "$1\\$2")
    .replace(/^( {4}|\t)/gm, "&#32;   ");
}

const label = s => markdown((s || "").trim().replace(/[\r\n]+/g, " "));

export function toMd(ss, name, { title, duration, until, times = true, speakers = true, people = [] } = {}) {
  const lines = ["# " + (label(title).replace(/ (#+)$/, " \\$1") || "文字起こし")];
  const info = [];
  if (Number.isFinite(duration)) info.push("- 長さ: " + (Number.isFinite(until) ? `録音 ${clock(duration)}／文字起こし ${clock(until)}まで` : clock(duration)));
  if (speakers && people.length) info.push("- 話者: " + people.map(label).join("、"));
  if (info.length) lines.push(info.join("\n"));
  for (const p of paragraphs(ss)) {
    const who = speakers && label(name(p[0].speaker));
    // 強調の両側を行端か空白にし、括弧で始まる名前でも太字になるようにする。
    const head = [who && "**" + who + "**", times && "`" + clock(p[0].start) + "`"].filter(Boolean).join(" ");
    lines.push((head ? head + "  \n" : "") + markdown(p.map(s => s.text).join("")));
  }
  return lines.join("\n\n") + "\n";
}

const cleanName = s => s.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").replace(/^[.\s]+|[.\s]+$/g, "");
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;

const encoder = new TextEncoder();
function shorten(text, bytes) {
  let out = "";
  for (const c of text) {
    bytes -= encoder.encode(c).length;
    if (bytes < 0) break;
    out += c;
  }
  return out.replace(/[.\s]+$/, "");
}

export function fileName(title, ext, early = false, split = false, until) {
  let mark = early ? (split ? "（分け直し前）" : "（話者分け前）") : "";
  if (Number.isFinite(until)) {
    title = title.replace(/（途中まで）$/, "");
    const time = clock(until).replace(/:(\d\d)$/, "分$1秒").replace(":", "時間");
    mark = `（途中・${time}まで）` + mark;
  }
  const ending = shorten(cleanName(ext), 239 - encoder.encode(mark).length);
  const suffix = mark + (ending ? "." + ending : "");
  const limit = 255 - encoder.encode(suffix).length;
  const base = shorten(cleanName(title || ""), limit) || "文字起こし";
  return (reserved.test(base) ? shorten("_" + base, limit) : base) + suffix;
}
