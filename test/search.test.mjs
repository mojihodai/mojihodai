import test from "node:test";
import assert from "node:assert/strict";
import { search, firstHit, stepHit } from "../public/lib/search.js";
import { compile, matches } from "../public/lib/dict.js";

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
