import test from "node:test";
import assert from "node:assert/strict";
import { textOf, sentences, retime } from "../public/lib/transcript.js";
import { parseRules, readTable, splitFrom, mergeRules, toCsv, compile, matches, applyRules, suggest } from "../public/lib/dict.js";

const rule = (from, to) => ({ from, to });
const make = text => sentences([{ text, start: 0, end: 1 }])[0];

test("旧辞書・貼り付け・CSV が混じっても行ごとに読み、削除を保つ", () => {
  const src = '\ufeff# 注釈\r\n誤り=正しい表記\nFROM\tTO\n間違って出る言葉,正しい表記\n\n甲,乙=丙\nあ＝い\nう→え\nお⇒か\nき->く\nけ=>こ\nさ\t\nし,\n"す,せ","そ""た"\nち=ち\n不明\n=つ';
  assert.deepEqual(parseRules(src), {
    rules: [rule("甲,乙", "丙"), rule("あ", "い"), rule("う", "え"), rule("お", "か"), rule("き", "く"),
      rule("け", "こ"), rule("さ", ""), rule("し", ""), rule("す,せ", 'そ"た')],
    bad: ["ち=ち", "不明", "=つ"]
  });
});

test("CSV の数式対策は往復可能", () => {
  const rules = [rule("=式", "+2"), rule("'=式", "-3"), rule("#コメント", "@x"), rule('、,"', "→"), rule("消す", ""), rule("from", "to"), rule("＝全角", "－3"), rule("＠甲", "＋乙")];
  const csv = toCsv(rules);
  assert.ok(csv.startsWith("\ufeff間違って出る言葉,正しい表記\r\n\"'=式\",\"'+2\""));
  assert.deepEqual(parseRules(csv), { rules, bad: [] });
});

test("区切りの判断と重複の統合", () => {
  assert.deepEqual(splitFrom("リアクト、リラクト/リヤクト，A/B テスト, 1,000,000"), ["リアクト", "リラクト", "リヤクト", "A/B テスト", "1,000,000"]);
  const old = [rule("A", "B"), rule("甲", "乙")];
  assert.deepEqual(mergeRules(old, [rule("A", ""), old[1], rule("B", "C"), rule("B", "D")]), {
    rules: [rule("A", ""), old[1], rule("B", "D")], added: 1, updated: 1
  });
  assert.equal(old[0].to, "B");
});

test("左から最長一致、英数字境界と全角英字、UTF-16 の位置、連鎖しない置換", () => {
  const c = compile([rule("東京", "首都"), rule("東京都", "東京"), rule("AI", "人工知能"), rule("人工知能", "AI")]);
  assert.deepEqual(matches("😀東京都のＡｉとMAIL", c), [{ start: 2, end: 5, rule: 1 }, { start: 6, end: 8, rule: 2 }]);
  assert.deepEqual(matches("MAIL AI2 3Ai", c), []);
  const same = make("そのまま"), s = make("東京都でaiとAI"), r = applyRules([s, same], c);
  assert.equal(r.ss[0].text, "東京で人工知能と人工知能");
  assert.equal(r.ss[1], same);
  assert.equal(s.text, "東京都でaiとAI");
  assert.deepEqual(r.hits, new Map([[1, 1], [2, 2]]));
  assert.equal(r.count, 3);
});

test("表記の統一後は一致として数えず、語の中の空白でも位置がずれない", () => {
  const c = compile([rule("ai", "AI")]), s = make("AI と ai の話");
  const r = applyRules([s], c);
  assert.equal(r.count, 1);
  assert.equal(r.ss[0].text, "AI と AI の話");
  assert.equal(applyRules(r.ss, c).count, 0);
});

test("離れた置換の間の時刻と空白を保ち、消えた文だけを除く", () => {
  const words = [{ text: "甲", start: 0, end: 0.01 }, { text: "中", start: 1, end: 2 }, { text: "乙", start: 3, end: 4 }];
  const [s] = sentences(words), r = applyRules([s, make("不要")], compile([rule("甲", "New York"), rule("乙", "末尾"), rule("不要", "")]));
  assert.equal(r.ss.length, 1);
  const [next] = r.ss;
  assert.equal(textOf(next.words), "New York中末尾");
  assert.equal(next.words[6].end, 0.01);
  assert.equal(next.words[7].start, 1);
  assert.equal(next.words[7].end, 2);
  assert.equal(next.words[8].start, 3);
  assert.equal(next.words.at(-1).end, 4);
  assert.equal(r.count, 3);
  const e = retime(s, "A 甲 B");
  assert.equal(applyRules([e], compile([rule("甲", "")])).ss[0].text, "A B");
});

test("手直しの候補は語を含め、大きな変更・離れた変更・挿入・削除を除く", () => {
  assert.deepEqual(suggest("リラクトの", "リアクトの"), rule("リラクト", "リアクト"));
  assert.deepEqual(suggest("今日は新曲を", "今日は進捗を"), rule("新曲", "進捗"));
  assert.deepEqual(suggest("Recatで", "Reactで"), rule("Recat", "React"));
  assert.deepEqual(suggest("Reectで", "Reactで"), rule("Reect", "React"));
  for (const [a, b] of [["ここ", "そこ"], ["山", "海"], ["追加", "追加する"], ["語尾です", "語尾"], ["同じ", "同じ"],
    ["東京と大阪", "京都と神戸"], ["ア".repeat(13), "イ".repeat(13)]]) assert.equal(suggest(a, b), null);
});

test("1000 規則を 2000 文に適用", () => {
  const c = compile(Array.from({ length: 1000 }, (_, i) => rule("用語" + i, "正解" + i)));
  const ss = Array.from({ length: 2000 }, (_, i) => make("本日の議題は用語" + (i % 1000) + "です。"));
  const r = applyRules(ss, c);
  assert.equal(r.count, 2000);
  assert.equal(r.hits.size, 1000);
  assert.equal(r.ss.at(-1).text, "本日の議題は正解999です。");
});

test("すでに直した形には 2 度当てない", () => {
  const c = compile([{ from: "売上", to: "売上高" }, { from: "山田", to: "株式会社山田" }]);
  assert.equal(matches("売上高と株式会社山田", c).length, 0);
  assert.equal(matches("売上と山田と売上高", c).length, 2);
});

test("表記の揺れと、くっつく文字を壊さない", () => {
  const run = (text, from, to) => applyRules(sentences([{ text, start: 0, end: 5 }]), compile([{ from, to }])).ss[0].text;
  assert.equal(run("AI開発とＡｉ開発とai開発とAi", "ai", "AI開発"), "AI開発とＡｉ開発とai開発とAI開発");
  assert.equal(run("aiとAI", "ai", "AI"), "AIとAI");
  assert.equal(run("甲か\u3099乙か", "か", "き"), "甲か\u3099乙き");
  assert.equal(run("🇯🇵と👩‍💻", "👩", "人"), "🇯🇵と👩‍💻");
  assert.equal(run("👍🏽と👍", "👍", "良"), "👍🏽と良");
  assert.deepEqual(mergeRules([{ from: "ai", to: "人工知能" }], [{ from: "ＡＩ", to: "生成AI" }]), { rules: [{ from: "ＡＩ", to: "生成AI" }], added: 0, updated: 1 });
});

test("表: 3 列目以降と空の行は使わず、セル内の改行や記号で別の規則を作らない", () => {
  const read = (s, o) => { const { rules, bad } = readTable(s, { csv: true, ...o }); return [rules, bad]; };
  assert.deepEqual(read('売上,売上高,メモ\r\n"a,b","c",\r\n,,\r\n本社,本社名,"担当\n大阪,大坂,続き"\r\nかぶ,株,ID=2\r\nかんすう,=SUM(A1:A2)\r\n#東京,東京\r\nえーと,\r\nfrom,to\r\n'), [[
    rule("売上", "売上高"), rule("a,b", "c"), rule("本社", "本社名"), rule("かぶ", "株"), rule("かんすう", "=SUM(A1:A2)"), rule("#東京", "東京"), rule("えーと", ""), rule("from", "to")], []]);
  assert.deepEqual(read('甲,乙\n"改\n行",丙\nひとつ\n,右だけ\n同じ,同じ\n'), [[rule("甲", "乙")], ['"改\n行",丙', "ひとつ", ",右だけ", "同じ,同じ"]]);
  assert.deepEqual(read('甲,乙\n"閉じない,丙\n丁,戊'), [[rule("甲", "乙")], ['"閉じない,丙\n丁,戊']]); assert.ok(readTable('甲,乙\n"丙').cut);
  assert.deepEqual(read('本社,本社名,"担当\n会議,中止,続き"壊れ\n大阪,大坂'), [[rule("大阪", "大坂")], ['本社,本社名,"担当\n会議,中止,続き"壊れ']]);
  for (const memo of ["担当\n会議=中止\nメモ", "長い\nメモ\nです", "タブ\tあり"]) assert.deepEqual(read(`本社,本社名,"${memo}"`), [[rule("本社", "本社名")], []]);
  assert.deepEqual(read('会議,"　"\n" ",左'), [[rule("会議", "")], ['" ",左']]);
  assert.deepEqual(readTable('会議,"開催\n京都,東京\n終了"', { sep: "," }), { table: true, head: false, sep: ",", rules: [], bad: ['会議,"開催\n京都,東京\n終了"'], cut: false });
  assert.deepEqual(readTable('甲\t乙\t読み\n"引用""符"\t"正,しい"\n\t\n').rules, [rule("甲", "乙"), rule('引用"符', "正,しい")]);
});

test("表: 見出しは 1 行目だけ。列が逆の見出しなら左右を直し、指定で変えられる", () => {
  for (const h of ["誤,正", "訂正前,訂正後", "Before,After", "間違って出る言葉,正しい表記"]) assert.deepEqual(readTable(h + "\n甲,乙").rules, [rule("甲", "乙")]);
  const back = "正しい表記,間違って出る言葉\nReact,りあくと";
  assert.deepEqual(readTable(back).rules, [rule("りあくと", "React")]);
  assert.deepEqual(readTable(back, { swap: true }).rules, [rule("React", "りあくと")]);
  assert.deepEqual(readTable("読み,用語\n甲,乙", { head: true }).rules, [rule("甲", "乙")]);
  assert.deepEqual(readTable("誤,正\n甲,乙", { head: false }).rules, [rule("誤", "正"), rule("甲", "乙")]);
  assert.deepEqual(readTable("甲,乙\n丙,", { swap: true }), { table: true, head: false, sep: ",", rules: [rule("乙", "甲")], bad: ["丙,"], cut: false });
  assert.deepEqual(readTable("会議=\n大阪=大坂", { swap: true }).rules, [rule("大坂", "大阪")]);
});

test("表: 書き出した CSV は、Excel が引用符を外しても元に戻る", () => {
  const rules = [rule("=C", "+D"), rule("'=式", "-3"), rule("#コメント", "@x"), rule("from", "to"), rule("＝全角", "－3")], csv = toCsv(rules);
  assert.deepEqual(readTable(csv, { csv: true }).rules, rules); assert.deepEqual(readTable(csv.replaceAll('"', ""), { csv: true }).rules, rules);
});

test("表でない書き方と、大きな表", () => {
  assert.deepEqual(readTable("リアクト=React\nあ→い\n不明"), { table: false, head: false, sep: undefined, rules: [rule("リアクト", "React"), rule("あ", "い")], bad: ["不明"], cut: false });
  assert.deepEqual(readTable("かぶ,株,ID=2").rules, [rule("かぶ", "株")]);
  assert.equal(parseRules("会議=会合\n誤=正\n修正前=修正後\nBefore=After\n訂正前=訂正後").rules.length, 5); // 旧い辞書は見出しとみなさない
  const t = performance.now(), r = readTable(Array.from({ length: 50000 }, (_, i) => `"誤${i}","正${i}"`).join("\r\n"), { csv: true }); assert.equal(r.rules.length, 50000); assert.ok(performance.now() - t < 2000);
});

test("辞書の確認と実行は長い語を優先し、削除する文も元の位置で数える", () => {
  const ss = [make("東京駅と東京"), make("不要"), make("東京駅")], ranges = [];
  const c = compile([rule("東京", "都内"), rule("東京駅", "中央駅"), rule("不要", "")]);
  const result = applyRules(ss, c, ranges);
  assert.deepEqual(ranges, [
    { i: 0, start: 0, end: 3, rule: 1 }, { i: 0, start: 4, end: 6, rule: 0 },
    { i: 1, start: 0, end: 2, rule: 2 }, { i: 2, start: 0, end: 3, rule: 1 },
  ]);
  assert.deepEqual([...result.hits], [[1, 2], [0, 1], [2, 1]]);
  assert.equal(result.count, ranges.length);
  assert.deepEqual(result.ss.map(s => s.text), ["中央駅と都内", "中央駅"]);
  assert.deepEqual(ss.map(s => s.text), ["東京駅と東京", "不要", "東京駅"]);
});

test("直した表記に含まれる短い語は確認にも実行にも含めない", () => {
  const ranges = [], c = compile([rule("売上", "売上高"), rule("上", "うえ")]);
  const result = applyRules([make("売上高と売上")], c, ranges);
  assert.deepEqual(ranges, [{ i: 0, start: 4, end: 6, rule: 0 }]);
  assert.equal(result.ss[0].text, "売上高と売上高");
});
