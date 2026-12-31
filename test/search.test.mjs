import test from "node:test";
import assert from "node:assert/strict";
import { search, replacementHits, firstHit, stepHit } from "../public/lib/search.js";
import { applyRules, compile, matches } from "../public/lib/dict.js";

const ss = (...texts) => texts.map(text => ({ text }));

test("英数字は幅と大小を揃え、置き換えの対象外の単語内も探す", () => {
  const text = "OpenＡＩ2 ai２";
  assert.equal(matches(text, compile([{ from: "ai2", to: "" }])).length, 1);
  assert.deepEqual(search(ss(text), "Ａi２"), [{ i: 0, start: 4, end: 7 }, { i: 0, start: 8, end: 11 }]);
});

test("記号は文字どおり。空欄、文をまたぐ一致、重なる一致は除く", () => {
  assert.deepEqual(search(ss("（Ａ）　.*[2]?", "a"), "(a) .*[2]?"), [{ i: 0, start: 0, end: 10 }]);
  assert.deepEqual(search(ss("あ", "い"), "あい"), []);
  assert.deepEqual(search(ss("あああ"), "ああ"), [{ i: 0, start: 0, end: 2 }]);
  assert.deepEqual(search(ss("あ"), "　 "), []);
});

test("半角と分離した濁点を含めて元の UTF-16 の位置を返す", () => {
  const lines = ss("🍞ｶﾞｯﾂ、ガッツ", "ガッツ");
  assert.deepEqual(search(lines, "ｶﾞｯﾂ"), [{ i: 0, start: 2, end: 6 }, { i: 0, start: 7, end: 11 }, { i: 1, start: 0, end: 3 }]);
  assert.deepEqual(search(lines, "カ"), []);
  assert.deepEqual(search(ss("👩‍💻"), "👩"), []);
});

test("文内と文間の順、途中から開始、前後の一周、0件", () => {
  const hits = search(ss("山田さん、山田さん", "休憩", "山田です"), "山田");
  assert.equal(firstHit(hits, { i: 0, start: 1 }), 1);
  assert.equal(firstHit(hits, hits[1]), 1);
  assert.equal(firstHit(hits, { i: 1, start: 0 }), 2);
  assert.equal(firstHit(hits, { i: 2, start: 1 }), 0);
  assert.equal(stepHit(hits, 0, -1), 2);
  assert.equal(stepHit(hits, 2, 1), 0);
  assert.equal(stepHit([], -1, 1), -1);
  assert.equal(firstHit([], hits[0]), -1);
});

test("置き換えの位置と件数は、表記の統一、削除、辞書の適用と一致する", () => {
  const lines = ss("😀OpenAIとＡｉ、ai", "AI", "ガとｶﾞ").map(s => ({ ...s, words: [{ ...s, start: 0, end: 1 }] }));
  const cases = [
    ["ai", "AI", [[0, 9, 11], [0, 12, 14]], ["😀OpenAIとAI、AI", "AI", "ガとｶﾞ"]],
    ["ai", "", [[0, 9, 11], [0, 12, 14], [1, 0, 2]], ["😀OpenAIと、", "ガとｶﾞ"]],
    ["ガ", "カ", [[2, 0, 1]], ["😀OpenAIとＡｉ、ai", "AI", "カとｶﾞ"]],
  ];
  for (const [from, to, offsets, expected] of cases) {
    const rule = { from, to }, hits = replacementHits(lines, rule), r = applyRules(lines, compile([rule]));
    assert.deepEqual(hits, offsets.map(([i, start, end]) => ({ i, start, end })));
    assert.equal(r.count, hits.length);
    assert.deepEqual(r.ss.map(s => s.text), expected);
  }
  for (const from of ["", "AI", "不在"]) assert.deepEqual(replacementHits(lines, { from, to: "AI" }), []);
});

test("置き換えた語の中を飛ばし、同じ文の途中から末尾、先頭の残りへ進む", () => {
  const lines = ss("山田と山田、山田", "山田さんと山田"), rule = { from: "山田", to: "山田さん" };
  let hit = { i: 0, start: 3 };
  for (const [i, start] of [[0, 3], [0, 8], [1, 5], [0, 0]]) {
    const hits = replacementHits(lines, rule);
    hit = hits[firstHit(hits, hit)];
    assert.deepEqual(hit, { i, start, end: start + 2 });
    const s = lines[i];
    s.text = s.text.slice(0, start) + rule.to + s.text.slice(hit.end);
  }
  assert.deepEqual(replacementHits(lines, rule), []);
  assert.equal(search(lines, rule.from).length, 5);
});
