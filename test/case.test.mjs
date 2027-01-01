import test from "node:test";
import assert from "node:assert/strict";
import { caseWords, letterCase } from "../public/lib/case.js";
import { appendWords, retime, sentences } from "../public/lib/transcript.js";
import { applyRules, compile, matches } from "../public/lib/dict.js";

const chars = (text, at = 0) => Array.from(text, (text, i) => ({
  text, start: at + i * 0.2, end: at + (i + 1) * 0.2, piece: i < 5 ? 0 : 3, join: true
}));
const same = ss => ss;
const body = ss => ss.map(s => s.text).join("");

test("固有名詞と略語はつづり・幅・記号を保ち、単語の一部だけは直さない", () => {
  assert.equal(letterCase("iphoneとipad、youtubeでchatgptとgithubとgoogle。"), "iPhoneとiPad、YouTubeでChatGPTとGitHubとGoogle。");
  assert.equal(letterCase("📱ｉｐｈｏｎｅ１５とｗｉｆｉ、wi-fiとｗｉ－ｆｉ。"), "📱ｉＰｈｏｎｅ１５とＷｉＦｉ、Wi-FiとＷｉ－Ｆｉ。");
  assert.equal(letterCase("aiとos、ok、pdf、gmo、abcd、3d、a1、l5s、4kです"), "AIとOS、OK、PDF、GMO、ABCD、3D、A1、L5S、4Kです");
  assert.equal(letterCase("未知のiphonexyzとbigappleとabcdef"), "未知のiphonexyzとbigappleとabcdef");
});

test("普通の英単語を兼ねる名前は日本語の単独語に限る", () => {
  assert.equal(letterCase("lineとmacとapple、zoom、slack、word、excel、teams、windows、xを使う"), "LINEとMacとApple、Zoom、Slack、Word、Excel、Teams、Windows、Xを使う");
  for (const s of ["apple", "this is my line", "open the windows", "英語でmy new app is on macと言った", "これはan apple, a wordです", "apple and zoom"]) assert.equal(letterCase(s), s);
  assert.equal(letterCase("英語でwatch youtube on my iphoneと書く"), "英語でwatch YouTube on my iPhoneと書く");
  for (const key of ["d", "a", "s", "to", "is", "the", "and", "for", "you", "my", "new", "web", "app", "note"]) {
    assert.equal(letterCase(key + "です"), key + "です");
  }
});

test("単位・序数・アドレスを略語にしない", () => {
  assert.equal(letterCase("速度は70kmで、kgとcmとmm、500ml、mbと32gb、2tb、120hzとph"), "速度は70kmで、kgとcmとmm、500mL、MBと32GB、2TB、120HzとpH");
  const s = "順に1st、2nd、3rd、11th、22nd。連絡はa.comとuser+ai@iphone.jpとhttps://github.com/iphone/ai?q=chatgptやａｉ．ｊｐまで";
  assert.equal(letterCase(s), s);
  assert.equal(body(appendWords([], null, chars(s), same).ss), s);
});

test("抜けの補完や話者の境目をまたいでも1語。時刻、piece、join は変えない", () => {
  const ws = chars("これはiphoneです。"), original = structuredClone(ws);
  const { ss } = appendWords([], null, ws, same);
  assert.equal(body(ss), "これはiPhoneです。");
  assert.deepEqual(ss[0].words, chars("これはiPhoneです。"));
  assert.deepEqual(ws, original);
  const split = sentences(ss[0].words, [{ start: 0, end: 1.2, speaker: 0 }, { start: 1.2, end: 3, speaker: 1 }]);
  assert.equal(split.length, 2);
  assert.equal(body(split), body(ss));
  assert.deepEqual(split.flatMap(s => s.words), ss[0].words);
});

test("英単語の間にある元の空白・join と、文を分ける無音を区別する", () => {
  const ws = chars("例はmy appleとai。");
  assert.equal(body(appendWords([], null, ws, same).ss), "例はmyappleとAI。"); // 表示の空白は従来通り
  const groups = [{ text: "例はmy", start: 0, end: 1 }, { text: "apple", start: 1, end: 2, join: false }];
  assert.deepEqual(caseWords(groups), groups);
  assert.equal(body(appendWords([], null, [...chars("日本語"), ...chars("apple", 3)], same).ss), "日本語apple");
});

test("未確定の末尾は認識時の表記から再判定し、どこで中断しても一括と一致", () => {
  const ws = chars("使うのはiphone。続きはabcdefとmy appleとline。時々ios");
  const all = appendWords([], null, ws, same);
  assert.equal(body(all.ss), "使うのはiPhone。続きはabcdefとmyappleとLINE。時々iOS");
  for (let i = 1; i < ws.length; i++) {
    const prev = JSON.parse(JSON.stringify(appendWords([], null, ws.slice(0, i), same)));
    assert.deepEqual(appendWords(prev.ss, prev.tail, ws.slice(i), same), all);
  }
});

test("利用者の辞書が優先。自動整形は辞書の置換件数に入らず、直した形には重ねない", () => {
  const dict = compile([{ from: "IPHONE", to: "iphone" }, { from: "ai", to: "AI用" }, { from: "gItHuB", to: "ギットハブ" }]);
  const apply = ss => applyRules(ss, dict).ss;
  const ws = chars("端末はiphone、aiとgithubとyoutube。"), before = appendWords([], null, ws, same);
  assert.equal(applyRules(before.ss, compile([])).count, 0);
  assert.equal(applyRules(before.ss, dict).count, 3);
  const a = appendWords([], null, ws.slice(0, 6), apply);
  const b = appendWords(a.ss, a.tail, ws.slice(6), apply);
  assert.equal(body(b.ss), "端末はiphone、AI用とギットハブとYouTube。");
  assert.deepEqual(matches(body(b.ss), dict), []);
  assert.deepEqual(b, appendWords([], null, ws, apply));
  assert.equal(body(sentences(b.ss.flatMap(s => s.words))), body(b.ss));
});

test("旧版で保存した末尾・確定済みの本文・手直しは再整形しない", () => {
  const first = sentences(chars("元のiphoneです。"))[0], edited = retime(first, "元のiPhOnEです。");
  const old = chars("今はmac", 5), tail = { at: 1, words: old };
  const ss = [edited, ...sentences(old)];
  const a = appendWords(ss, tail, chars("とipad", 6), same);
  const b = appendWords(a.ss, a.tail, chars("とai。", 7), same);
  assert.equal(body(b.ss), "元のiPhOnEです。今はmacとiPadとAI。");
  assert.equal(b.ss[0], edited);
  assert.equal(body(sentences(chars("昔のiphoneとai"))), "昔のiphoneとai");
});

test("規格の小文字・直後に次の数が続く単位を保つ", () => {
  assert.equal(letterCase("無線は802.11axと802.11ac、端末はa1。約10km6マイル"), "無線は802.11axと802.11ac、端末はA1。約10km6マイル");
});

test("URLのクエリが文や保存の境目で分かれても整形しない", () => {
  const ws = chars("参照はhttps://a.com/path?iphone=ai&x=githubです。次はiphoneです。");
  const all = appendWords([], null, ws, same);
  assert.equal(body(all.ss), "参照はhttps://a.com/path?iphone=ai&x=githubです。次はiPhoneです。");
  for (let i = 1; i < ws.length; i++) {
    const a = appendWords([], null, ws.slice(0, i), same);
    assert.deepEqual(appendWords(a.ss, a.tail, ws.slice(i), same), all);
  }
});

test("英字: 機種名の後ろの語と、カタカナと組になる表記も整える", () => {
  for (const [from, to] of [
    ["iphone17proを買う", "iPhone17Proを買う"], ["iphone17promaxです", "iPhone17ProMaxです"], ["windows11の設定", "Windows11の設定"],
    ["gemini3proを使う", "gemini3proを使う"], ["l5sとa1", "L5SとA1"],
    ["tシャツとyシャツ", "TシャツとYシャツ"], ["eメールを送る", "Eメールを送る"], ["vsコードで書く", "VSコードで書く"], ["aとtの値", "aとtの値"]
  ]) assert.equal(letterCase(from), to);
});
