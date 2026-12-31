import test from "node:test";
import assert from "node:assert/strict";
import { retime, sentences } from "../public/lib/transcript.js";
import { cues, toTxt, toMd, toSrt, toVtt, toCsv, toJson, fileName } from "../public/lib/export.js";

const ss = sentences([{ text: "記録。", start: 12, end: 15 }]);
const name = () => "田中";

test("既定の各形式は従来どおり", () => {
  assert.equal(toTxt(ss, name), "[00:12] 田中\n記録。\n");
  assert.equal(toSrt(ss, name), "1\n00:00:12,000 --> 00:00:15,000\n田中: 記録。\n");
  assert.equal(toVtt(ss, name), "WEBVTT\n\n00:00:12.000 --> 00:00:15.000\n<v 田中>記録。\n");
  assert.equal(toCsv(ss, name), '\ufeff開始,終了,話者,本文\r\n00:00:12.000,00:00:15.000,"田中","記録。"\r\n');
  assert.deepEqual(JSON.parse(toJson(ss, name)), [{ start: 12, end: 15, speaker: "田中", text: "記録。" }]);
});

test("話者なしなら名前を参照せず、CSV の列と JSON のキーも省く", () => {
  const opts = { speakers: false, times: false, people: ["田中"] };
  assert.equal(toTxt(ss, null, opts), "記録。\n");
  assert.equal(toMd(ss, null, opts), "# 文字起こし\n\n記録。\n");
  assert.equal(toSrt(ss, null, opts), "1\n00:00:12,000 --> 00:00:15,000\n記録。\n");
  assert.equal(toVtt(ss, null, opts), "WEBVTT\n\n00:00:12.000 --> 00:00:15.000\n記録。\n");
  assert.equal(toCsv(ss, null, opts), '\ufeff開始,終了,本文\r\n00:00:12.000,00:00:15.000,"記録。"\r\n');
  assert.deepEqual(JSON.parse(toJson(ss, null, opts)), [{ start: 12, end: 15, text: "記録。" }]);
});

test("Markdown は段落単位で時刻と名前を独立に切り替える", () => {
  const opts = { title: "会議", duration: 65, people: ["田中", "鈴木"] };
  assert.equal(toMd(ss, name, opts), "# 会議\n\n- 長さ: 01:05\n- 話者: 田中、鈴木\n\n**田中** `00:12`  \n記録。\n");
  assert.match(toMd(ss, () => "（田中）", { times: false }), /\n\*\*（田中）\*\*  \n記録。/);
  assert.match(toMd(ss, name, { speakers: false }), /\n`00:12`  \n記録。/);
  assert.equal(toMd(ss, () => "", { times: false }), "# 文字起こし\n\n記録。\n");
});

test("Markdown の見出し・リスト・記号を本文、題名、名前で保護する", () => {
  const text = "# 見出し\r\n- 箇条書き\n+ 追加\n1. 項目\n> 引用\n*_\`[]<>|~\\";
  const md = toMd([{ ...ss[0], text }], () => "[担当]", { title: "実験* #", people: ["[担当]"] });
  assert.ok(md.startsWith("# 実験\\* \\#\n\n- 話者: \\[担当\\]\n\n**\\[担当\\]**"));
  assert.ok(md.endsWith("\\# 見出し\n\\- 箇条書き\n\\+ 追加\n1\\. 項目\n\\> 引用\n\\*\\_\\`\\[\\]\\<\\>\\|\\~\\\\\n"));
  assert.ok(!md.includes("\r"));
});

test("保存名は拡張子込みで 255 バイト以内、予約名と禁止文字を避ける", () => {
  assert.equal(fileName(" .会議の記録. ", ".md"), "会議の記録.md");
  assert.equal(fileName("... ", "txt"), "文字起こし.txt");
  for (const t of ["CON", "aux.txt", "lpt9", "com¹", "NuL", "PRN"]) assert.equal(fileName(t, "srt"), "_" + t + ".srt");
  assert.equal(fileName("a:b/c?d\0", "txt"), "a_b_c_d_.txt");
  const n = fileName("会議😀".repeat(200), "json");
  assert.ok(n.endsWith(".json") && Buffer.byteLength(n) <= 255 && n.isWellFormed());
  assert.ok(Buffer.byteLength(fileName("", "あ".repeat(100))) <= 255);
});

test("話者分け前の印は題名を短くしても拡張子の手前に残す", () => {
  assert.equal(fileName(" 会議. ", ".md", true), "会議（話者分け前）.md");
  assert.equal(fileName("CON", "txt", true), "_CON（話者分け前）.txt");
  assert.equal(fileName("会議", "md", false), "会議.md");
  assert.equal(fileName("会議", "md", true, true), "会議（分け直し前）.md");
  const again = fileName("会議😀".repeat(200), "txt", true, true);
  assert.ok(again.endsWith("（分け直し前）.txt") && Buffer.byteLength(again) <= 255 && again.isWellFormed());
  const n = fileName("会議😀".repeat(200), "json", true);
  assert.ok(n.endsWith("（話者分け前）.json") && Buffer.byteLength(n) <= 255 && n.isWellFormed());
  assert.ok(Buffer.byteLength(fileName("", "あ".repeat(100), true)) <= 255);
});

test("途中版は題名によらず時刻を付け、Markdown 以外の中身を変えない", () => {
  const opts = { title: "会議", duration: 92.16, until: 34.99 };
  for (const title of ["会議", "会議（途中まで）"]) {
    assert.equal(fileName(title, "md", false, false, opts.until), "会議（途中・00分34秒まで）.md");
  }
  const long = fileName("会議😀".repeat(200), "srt", true, true, 3725);
  assert.ok(long.endsWith("（途中・1時間02分05秒まで）（分け直し前）.srt") && Buffer.byteLength(long) <= 255);
  assert.match(toMd(ss, name, opts), /- 長さ: 録音 01:32／文字起こし 00:34まで\n/);
  for (const format of [toTxt, toSrt, toVtt, toCsv, toJson]) assert.equal(format(ss, name, opts), format(ss, name));
});

test("字幕は重ならず、濁点だけを次に送らない", () => {
  const w = (text, start, end) => ({ text, start, end, join: true }), s = (speaker, ...words) => ({ speaker, words, start: words[0].start, end: words.at(-1).end, text: words.map(x => x.text).join("") });
  const near = cues([s(0, w("そ", 0.02, 0.06)), s(1, w("れ", 0.06, 0.1)), s(0, w("で", 0.1, 0.1)), s(1, w("は", 0.1, 0.5))]);
  near.forEach((c, i) => { assert.ok(c.end > c.start); if (i) assert.ok(c.start >= near[i - 1].end); });
  const long = cues([s(0, ...[..."一".repeat(35) + "か\u3099です。"].map((c, i) => w(c, i * 0.1, i * 0.1 + 0.1)))]);
  assert.equal(long[1].text, "か\u3099です。");
  for (const c of ["👩‍💻", "🇯🇵"]) for (const n of [32, 33, 34, 35]) assert.ok(cues([s(0, ...[..."一".repeat(n) + c + "です。"].map((c, i) => w(c, i * 0.1, i * 0.1 + 0.1)))]).some(x => x.text.includes(c)));
  const tiny = cues([...[0, 0.01, 0.02, 0.03].map((t, i) => s(i % 2, w("あ", t, t + 0.01))), s(0, w("次", 0.04, 0.5))]);
  assert.equal(tiny.at(-1).start, 0.04);
});

test("字幕は同じ文の語尾だけを残さず、別の短い発話はそのままにする", () => {
  const make = text => sentences([...text].map((text, i) => ({ text, start: i / 10, end: (i + 1) / 10, join: true })));
  for (const text of ["あ".repeat(36) + "す。", "い".repeat(72) + "た。", "う".repeat(35) + "、ね。", "え".repeat(18) + "AI2026" + "お".repeat(14), "あ".repeat(35) + "😀。"]) {
    const s = make(text), c = cues(s);
    assert.equal(c.map(x => x.text).join(""), text);
    assert.ok(c.every((x, i) => x.text.isWellFormed() && x.text.length <= 36 && x.text.length >= 4 && x.end > x.start && (!i || x.start >= c[i - 1].end)));
    if (text.includes("AI")) assert.ok(c.some(x => x.text.includes("AI2026")));
    for (const format of [toSrt, toVtt]) for (const x of c) assert.ok(format(s, () => "").includes(x.text));
  }
  const text = "あ".repeat(13) + "、" + "い".repeat(22) + "す。";
  assert.equal(cues(make(text))[0].text, text.slice(0, 14));
  assert.equal(cues(make(text + "はい。")).at(-1).text, "はい。");
  assert.equal(cues(sentences([{ start: 0, end: 5, text }])).map(x => x.text).join(""), text);
  const spaced = "あ".repeat(36) + " " + "a".repeat(42);
  const lines = cues([retime(ss[0], spaced)]);
  assert.equal(lines.map(x => x.text).join(""), spaced);
  assert.ok(lines.every(x => x.text.trim() && x.text.length <= 36));
});

test("CSV: 数式と見なされる本文と話者名の前に ' を付ける", () => {
  for (const s of ["=1+1", "+1", "-1", "@a", "＝1+1", "＋1", "－1", "＠a", " =1", "　＝1", "\t=1"]) {
    const row = toCsv([{ start: 0, end: 1, speaker: 0, text: s, words: [] }], () => s).split("\r\n")[1];
    assert.ok(row.endsWith(`"'${s}","'${s}"`), JSON.stringify(row));
  }
  assert.ok(toCsv([{ start: 0, end: 1, speaker: 0, text: "3-1です", words: [] }], () => "田中").includes('"田中","3-1です"'));
});
