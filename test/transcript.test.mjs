import test from "node:test";
import assert from "node:assert/strict";
import { split, piece } from "../public/lib/chunk.js";
import { durationMatch, Resampler } from "../public/lib/audio.js";
import { logmel, segments, SpeakerCache, SPK, DIM, MELS } from "../public/lib/sortformer.js";
import { sentences, retime, paragraphs, textOf } from "../public/lib/transcript.js";
import { applyRules, compile, parseRules } from "../public/lib/dict.js";
import { cues, toSrt, toVtt, toCsv, clock } from "../public/lib/export.js";

const chars = (t, at = 0, d = 0.1) => [...t].map((c, i) => ({ text: c, start: at + i * d, end: at + (i + 1) * d, join: i > 0 }));

test("履歴の音声は前後3秒まで。長さが不明なら復号を待つ", () => {
  for (const d of [89, 92, 95]) assert.equal(durationMatch(92, d), true);
  for (const d of [20, 88.999, 95.001]) assert.equal(durationMatch(92, d), false);
  for (const d of [0, NaN, Infinity, undefined]) assert.equal(durationMatch(92, d), null);
});

test("分割は全体を隙間なく覆い、静かな所で切る", () => {
  const pcm = new Int16Array(16000 * 60).map((_, i) => (i % 128000 > 120000 ? 0 : 8000 * Math.sin(i / 5)));
  const ps = split(pcm); assert.equal(ps[0][0], 0); assert.equal(ps.at(-1)[1], pcm.length);
  ps.slice(1).forEach((p, i) => assert.equal(p[0], ps[i][1]));
  for (const [a, b] of ps) assert.ok(b - a <= 15.1 * 16000 && b > a);
  for (const [a] of ps.slice(1)) assert.ok(a % 128000 > 120000, `無音でない所で切れた ${a / 16000}`);
  assert.deepEqual(split(new Int16Array(16000 * 19)), [[0, 304000]]); assert.deepEqual(split(new Int16Array(0)), []);
  assert.equal(piece(pcm, 0, 16000).x.length, 16000 + 9600); assert.equal(piece(pcm, 0, pcm.length).lead, 0);
});

for (const rate of [48000, 44100, 22050, 8000, 16000]) test(`リサンプル ${rate} Hz: 長さと波形が合う`, () => {
  const out = [], rs = new Resampler(rate, x => out.push(...x)), n = rate * 2, x = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / rate));
  for (let i = 0; i < n; i += 1000) rs.push(x.subarray(i, i + 1000)); rs.flush();
  assert.equal(out.length, 32000); let e = 0; for (let i = 500; i < 31500; i++) e = Math.max(e, Math.abs(out[i] - Math.sin((2 * Math.PI * 440 * i) / 16000)));
  assert.ok(e < 0.01, `最大誤差 ${e}`);
});

test("話者区間: 重なりを残し、上限を超えた話者は近い人にまとめる", () => {
  const T = 1000, p = new Float32Array(T * SPK), set = (s, a, b, v = 0.9) => { for (let t = a; t < b; t++) p[t * SPK + s] = v; };
  set(0, 0, 400); set(1, 350, 700); set(2, 700, 900); set(1, 700, 900, 0.2); set(3, 950, 960);
  assert.deepEqual(segments(p, T), { speakers: 3, turns: [{ start: 0, end: 4, speaker: 0 }, { start: 3.5, end: 7, speaker: 1 }, { start: 7, end: 9, speaker: 2 }] });
  const two = segments(p, T, { count: 2 }); assert.equal(two.speakers, 2); assert.equal(two.turns.find(x => x.end > 8).speaker, 1);
  assert.deepEqual(segments(new Float32Array(10 * SPK), 10), { speakers: 0, turns: [] });
});

test("話者の記憶: 長い録音でも大きさが一定で、全話者のコマを残す", () => {
  const c = new SpeakerCache(), quiet = new Float32Array(DIM).fill(-1);
  for (let k = 0; k < 6; k++) { const n = 340, w = c.size + n, p = new Float32Array(w * SPK); c.cache.concat(c.fifo).forEach((f, i) => { p[i * SPK + (f.e[0] < 0 ? 7 : f.e[0])] = f.e[0] < 0 ? 0 : 0.95; }); for (let i = 0; i < n; i++) p[(c.size + i) * SPK + (k % 3)] = 0.95; c.update(p, new Float32Array(n * DIM).fill(k % 3), n, quiet); assert.ok(c.size <= 304); }
  assert.deepEqual([...new Set(c.cache.map(f => f.e[0]))].sort((a, b) => a - b), [-1, 0, 1, 2]); assert.equal(c.cache.length, 264);
  const m = logmel(Int16Array.from({ length: 16000 }, (_, i) => 8000 * Math.sin((2 * Math.PI * 1000 * i) / 16000)), 50, 1); assert.equal(m.length, MELS); assert.ok(Math.abs(m.indexOf(Math.max(...m)) - 42) < 4);
});

test("話者の変わり目を文末に合わせ、短い返事は残す", () => {
  const ws = [...chars("そうですね。", 0), ...chars("はい。", 0.7), ...chars("では次に進みます。", 1.2)];
  const s = sentences(ws, [{ start: 0, end: 0.8, speaker: 0 }, { start: 0.8, end: 1.05, speaker: 1 }, { start: 1.1, end: 3, speaker: 0 }]);
  assert.deepEqual(s.map(x => [x.speaker, x.text]), [[0, "そうですね。"], [1, "はい。"], [0, "では次に進みます。"]]);
  assert.equal(sentences(ws).length, 3); assert.equal(paragraphs(s).length, 3);
  const mid = sentences(chars("売上は増えました、すごいですねどうして。", 0, 0.2), [{ start: 0, end: 1.9, speaker: 0 }, { start: 1.9, end: 4, speaker: 1 }]);
  assert.deepEqual(mid.map(x => [x.speaker, x.text]), [[0, "売上は増えました、"], [1, "すごいですねどうして。"]]);
});

test("編集と辞書で時刻が保たれる", () => {
  const [s] = sentences(chars("リラクトの新曲を確認。", 10)), d = compile(parseRules("リラクト=React\n# 注\n新曲＝進捗\nだめな行\n").rules);
  const r = applyRules([s], d).ss[0]; assert.equal(r.text, "Reactの進捗を確認。"); assert.equal(textOf(r.words), r.text);
  assert.equal(r.words[0].start, 10); assert.equal(r.words.at(-1).end, s.end); r.words.slice(1).forEach((w, i) => assert.ok(w.start >= r.words[i].start - 1e-9));
  assert.equal(retime(s, "New York の話").words.length, 9); assert.equal(textOf(retime(s, "New York").words), "New York");
});

test("字幕", () => {
  const ss = sentences([...chars("あ".repeat(20) + "、" + "い".repeat(50) + "。"), ...chars("<b>。", 8)]), c = cues(ss);
  assert.ok(c.every(x => x.text.length <= 37)); assert.equal(c[0].text, "あ".repeat(20) + "、"); c.slice(1).forEach((x, i) => assert.ok(x.start >= c[i].end - 1e-9));
  assert.match(toSrt(ss, () => "話者1"), /^1\n00:00:00,000 --> 00:00:02,100\n話者1: あ/); assert.match(toVtt(ss, () => ""), /&lt;b&gt;/);
  assert.match(toCsv([{ start: 0, end: 1, speaker: 0, text: "=1+1" }], () => ""), /"'=1\+1"/); assert.equal(clock(3725), "1:02:05");
});

test("gaps: 声がある空白だけを認識し直しの対象にする", async () => {
  const { missed, voiceLevel, filler } = await import("../public/lib/gaps.js");
  const pcm = new Int16Array(16000 * 10); for (let i = 16000 * 3; i < 16000 * 5; i++) pcm[i] = 6000 * Math.sin(i / 8);
  const g = missed(pcm, 1, 7); assert.ok(g && g[0] <= 48000 && g[1] >= 80000 && g[0] >= 16000 && g[1] <= 112000, String(g));
  assert.equal(missed(pcm, 5.1, 9), null); assert.equal(missed(pcm, 3.2, 3.9), null); assert.equal(missed(pcm, 9.5, 30), null);
  assert.ok(Math.abs(voiceLevel(pcm, [{ start: 3.5, end: 4 }]) + 17.7) < 0.5); assert.equal(voiceLevel(pcm, []), null);
  assert.ok(filler("うん。うんうん。") && filler("") && !filler("はい。") && !filler("ありがとう。"));
});

test("gaps: 既知の声より小さくても、周囲より12 dB大きい音が0.4秒あれば拾う", async () => {
  const { missed } = await import("../public/lib/gaps.js");
  const sample = (base, loud, frames = 20) => new Int16Array(32000).fill(base).fill(loud, 40 * 320, (40 + frames) * 320);
  const soft = sample(25, 100), original = soft.slice();
  assert.ok(missed(soft, 0, 2, -15));
  assert.deepEqual(soft, original);
  assert.equal(missed(soft, 0, 2), null);
  assert.equal(missed(sample(26, 100), 0, 2, -15), null);
  assert.equal(missed(sample(0, 58), 0, 2, -15), null);
  assert.equal(missed(sample(0, 100, 19), 0, 2, -15), null);
  assert.ok(missed(sample(3000, 3000), 0, 2, -15));
});

test("smooth: 揺れをならし、替わり目を近くの読点や間に寄せ、数字の途中では切らない", async () => {
  const { smooth } = await import("../public/lib/transcript.js");
  const mk = (t, gapAt = -1) => { let at = 0; return [...t.matchAll(/[^、。][、。]?/g)].map(([text], i) => { if (i === gapAt) at += 0.3; return { text, start: at, end: (at += 0.2) }; }); };
  const sp = (n, k) => Array.from({ length: n }, (_, i) => +(i >= k)), at = (ws, k) => smooth(ws, sp(ws.length, k)).indexOf(1);
  assert.equal(at(mk("ああああああいいいいいい。"), 6), 6); assert.equal(at(mk("ああああああいいいいいい。", 7), 6), 7);
  assert.equal(at(mk("あああああ、いいいいいいい。"), 6), 5); assert.equal(at(mk("先週だけで10万回を超えました。"), 7), 5);
  assert.deepEqual([...new Set(smooth(mk("ああああああああ。"), [0, 0, 0, 1, 0, 0, 0, 0]))], [0]);
  assert.deepEqual([...new Set(smooth(mk("ああああああいいいああああああ。"), [0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0]))], [0]); // 文の途中の 0.6 秒
});

test("編集: 空白を保ち、文頭への挿入や長い英字でも字幕の時刻が進む", () => {
  const s = sentences(chars("大阪です。"))[0], a = retime(s, "東京 大阪 New York です。");
  assert.equal(textOf(a.words), "東京 大阪 New York です。"); assert.equal(sentences(a.words)[0].text, a.text);
  const b = retime(s, "あ".repeat(80) + "大阪です。"), c = cues([b]); assert.ok(c.length > 1 && c.every((x, i) => x.end > x.start && (!i || x.start > c[i - 1].start)));
  assert.deepEqual(cues([retime(s, "a".repeat(48))]).map(x => x.text.length), [36, 12]);
});

test("認識: 時刻が区間の端に寄っても同じ所を繰り返さず、失敗した塊は飛ばして最後まで進む", async () => {
  const { Asr } = await import("../public/lib/asr.js"), pcm = Int16Array.from({ length: 16000 * 60 }, (_, i) => 6000 * Math.sin(i / 8));
  const r = new Asr(), seen = new Map(); let calls = 0, done = 0;
  r.piece = async (x, a, b, id) => { if (++calls > 500) throw new Error("終わらない"); const k = `${a}-${b}`; seen.set(k, (seen.get(k) || 0) + 1); return [{ text: "あい", start: a / 16000, end: a / 16000, join: false, piece: id }]; };
  await r.run(pcm, (_, d) => (done = d)); assert.equal(done, 1); assert.ok(calls < 500);
  const q = new Asr(); q.w = { terminate() {} }; q.start = async () => { q.w = { terminate() {} }; }; let n = 0; done = 0;
  q.call = async () => { if (++n === 2 || n === 3) throw new Error("故障"); return { words: [{ text: "はい。", start: 1, end: 9 }], heap: 0 }; };
  const warn = console.warn; console.warn = () => {}; try { await q.run(pcm, (_, d) => (done = d), { recover: false }); } finally { console.warn = warn; }
  assert.equal(done, 1); assert.equal(q.skipped.length, 1);
});
