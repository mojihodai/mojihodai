import test from "node:test";
import assert from "node:assert/strict";
import { textOf, sentences, retime } from "../public/lib/transcript.js";
import { cut, setSpeaker, mergeSpeakers, talk } from "../public/lib/edit.js";

const make = (text, speaker = 0) => ({ ...sentences([{ text, start: 0, end: [...text].length }])[0], speaker });

test("語中を分けても元の語と時刻と空白が復元できる", () => {
  const s = sentences([{ text: "New", start: 1, end: 2 }, { text: "York", start: 3, end: 5 }])[0];
  for (const offset of [3, 4, 6]) {
    const [a, b] = cut(s, offset);
    assert.equal(textOf([...a.words, ...b.words]), s.text);
    assert.deepEqual([a.end, b.start], offset === 6 ? [4, 4] : [2, 3]);
  }
  assert.equal(cut(s, 0), null);
  assert.equal(cut(s, s.text.length), null);
  assert.equal(s.words[1].text, "York");
});

test("結合文字・絵文字は途中で切らない", () => {
  for (const cluster of ["は\u3099", "😀", "👩🏽‍💻"]) {
    const s = make("甲" + cluster + "乙");
    assert.equal(cut(s, 2)[0].text, "甲");
    assert.deepEqual(setSpeaker([s], { i: 0, offset: 1 }, { i: 0, offset: 2 }, 1).map(x => x.text), ["甲", cluster, "乙"]);
  }
});

test("話者の変更は指定した範囲だけ。句読点や空白は文に残す", () => {
  const s = retime(make("あいうえお"), "あ いう えお"), t = make("「はい。」"), u = make("次");
  const p = (i, offset) => ({ i, offset });
  const out = setSpeaker([s, t, u], p(1, 3), p(0, 2), 1);
  assert.deepEqual(out.map(x => [x.text, x.speaker]), [["あ", 0], ["いう えお", 1], ["「はい。」", 1], ["次", 0]]);
  assert.equal(out[3], u);
  assert.equal(setSpeaker([s], p(0, 1), p(0, 2), 1)[0], s);
  assert.equal(setSpeaker([s], p(0, 2), p(0, 3), 0)[0], s);
  const parts = setSpeaker([s], p(0, 2), p(0, 4), 1);
  assert.equal(textOf(parts.flatMap(x => x.words)), s.text);
  assert.deepEqual(parts.map(x => x.speaker), [0, 1, 0]);
  assert.equal(s.speaker, 0);
});

test("統合先が前後どちらにあっても番号を詰め、不明話者を集計しない", () => {
  const ss = [-1, 0, 1, 2, 3].map(k => make("発言", k)), names = ["甲", "乙", "丙", "丁"];
  const r = mergeSpeakers(ss, names, 3, 1);
  assert.deepEqual(r.names, ["甲", "丙", "丁"]);
  assert.deepEqual(r.ss.map(s => s.speaker), [-1, 0, 2, 1, 2]);
  assert.equal(r.ss[1], ss[1]);
  assert.deepEqual(talk(r.ss, 4), [2, 2, 4, 0]);
  assert.deepEqual(mergeSpeakers(ss, names, 0, 2).ss.map(s => s.speaker), [-1, 0, 1, 0, 2]);
});
