import { textOf } from "./transcript.js";

const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ja") : null;

/** 1 文字が複数の符号でできていることがある文か(濁点の分離、肌の色、家族、国旗など) */
export const complex = text => /[\p{M}\p{Emoji_Modifier}\u200d\u{1F1E6}-\u{1F1FF}]/u.test(text);

// 選択の両端が書記素の途中なら、その文字を丸ごと含める。
export function boundary(text, offset, right = false) {
  if (offset <= 0) return 0;
  if (offset >= text.length) return text.length;
  if (segments) {
    const { index, segment } = segments.segment(text).containing(offset);
    return right && index < offset ? index + segment.length : index;
  }
  for (const m of text.matchAll(/.(?:[\p{M}\p{Emoji_Modifier}]|\u200d.)*/gsu)) {
    const end = m.index + m[0].length;
    if (end > offset) return right && m.index < offset ? end : m.index;
  }
  return text.length;
}

export function cut(s, offset) {
  offset = boundary(s.text, offset);
  if (!offset || offset === s.text.length) return null;
  const left = [], right = [];
  let pos = 0;
  for (const w of s.words) {
    while (/\s/.test(s.text[pos])) pos++;
    const k = offset - pos;
    if (k <= 0) right.push(w);
    else if (k >= w.text.length) left.push(w);
    else {
      const first = w.text.slice(0, k), last = w.text.slice(k);
      const time = w.start + (w.end - w.start) * [...first].length / [...w.text].length;
      left.push({ ...w, text: first, end: time });
      right.push({ ...w, text: last, start: time, join: true, space: false });
    }
    pos += w.text.length;
  }
  if (!left.length || !right.length) return null;
  return [
    { ...s, end: left.at(-1).end, words: left, text: textOf(left) },
    { ...s, start: right[0].start, words: right, text: textOf(right) }
  ];
}

export function setSpeaker(ss, from, to, speaker) {
  if (from.i > to.i || (from.i === to.i && from.offset > to.offset)) [from, to] = [to, from];
  const out = [];
  ss.forEach((s, i) => {
    const a = i === from.i ? from.offset : 0, b = i === to.i ? to.offset : s.text.length;
    if (i < from.i || i > to.i || s.speaker === speaker || !s.text.slice(a, b).trim()) {
      out.push(s);
      return;
    }
    const rest = /^[\s\p{P}]*$/u;
    const end = rest.test(s.text.slice(b)) ? s.text.length : boundary(s.text, b, true);
    const start = rest.test(s.text.slice(0, a)) ? 0 : a;
    const [body, tail] = cut(s, end) || [s, null];
    const [head, selected] = cut(body, start) || [null, body];
    if (head) out.push(head);
    out.push({ ...selected, speaker });
    if (tail) out.push(tail);
  });
  return out;
}

export function mergeSpeakers(ss, names, a, b) {
  if (a === b || a < 0 || b < 0 || a >= names.length || b >= names.length) return { ss, names };
  return {
    ss: ss.map(s => {
      const k = s.speaker === b ? a : s.speaker, speaker = k > b ? k - 1 : k;
      return s.speaker === speaker ? s : { ...s, speaker };
    }),
    names: names.filter((_, i) => i !== b)
  };
}

export function talk(ss, n) {
  const seconds = Array(n).fill(0);
  for (const s of ss) if (s.speaker >= 0 && s.speaker < n) seconds[s.speaker] += Math.max(0, s.end - s.start);
  return seconds;
}
