import { compile, keyOf, matches } from "./dict.js";
import { complex } from "./edit.js";

// 辞書と同じ英数字に加え、空白やカナの幅も揃える。丸数字などはそのまま。
const fold = text => keyOf(text).replace(/[　｡-￮]/g, c => c.normalize("NFKC")).normalize("NFC");
const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ja") : null;

function prepare(text) {
  if (!complex(text) && !/[ﾞﾟ]/.test(text)) {
    const value = fold(text);
    if (value.length === text.length) return { value };
  }
  // 「ｶﾞ」など、長さが変わる文は書記素の境目だけ元の位置を覚える。
  const offsets = [0]; let value = "";
  const chars = segments ? segments.segment(text) : text.matchAll(/.(?:[ﾞﾟ\p{M}\p{Emoji_Modifier}]|\u200d.)*/gsu);
  for (const part of chars) {
    const c = part.segment ?? part[0];
    value += fold(c); offsets[value.length] = part.index + c.length;
  }
  return { value, offsets };
}

/** 文の順に、重ならない一致を返す。置き換えと違い英数字の途中も探す。 */
export function search(ss, query) {
  const q = fold(query.trim()), hits = [];
  if (!q) return hits;
  ss.forEach(({ text }, i) => {
    const { value, offsets } = prepare(text);
    for (let a = value.indexOf(q); a >= 0;) {
      const b = a + q.length, start = offsets ? offsets[a] : a, end = offsets ? offsets[b] : b;
      const ok = start !== undefined && end !== undefined;
      if (ok) hits.push({ i, start, end });
      a = value.indexOf(q, ok ? b : a + 1);
    }
  });
  return hits;
}

/** 辞書と同じ規則で、実際に置き換わる所だけを返す。 */
export function replacementHits(ss, rule) {
  const hits = [], c = compile([rule]);
  if (c.root.size) ss.forEach(({ text }, i) => {
    for (const { start, end } of matches(text, c)) hits.push({ i, start, end });
  });
  return hits;
}

/** 指定位置以降の最初の一致。末尾を過ぎたら先頭に戻る。 */
export function firstHit(hits, { i, start }) {
  const at = hits.findIndex(h => h.i > i || (h.i === i && h.start >= start));
  return at < 0 && hits.length ? 0 : at;
}

export const stepHit = (hits, at, delta) => hits.length ? (at + delta + hits.length) % hits.length : -1;
