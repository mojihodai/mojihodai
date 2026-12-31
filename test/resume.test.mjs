import test from "node:test";
import assert from "node:assert/strict";
import { Asr } from "../public/lib/asr.js";
import { Diarizer } from "../public/lib/diarize.js";
import { audioKey, peaksOf, RATE, recordingMatch, similarRecording } from "../public/lib/audio.js";
import { split } from "../public/lib/chunk.js";
import { appendWords, resumeSpeakers, sentences } from "../public/lib/transcript.js";
import { applyRules, compile } from "../public/lib/dict.js";

test("照合は長さと全体の中身で決める。同じ長さで途中や末尾だけ異なる音声を区別", () => {
  const pcm = new Int16Array(RATE * 30).fill(-2000), key = audioKey(pcm);
  assert.equal(audioKey(pcm.slice()), key);
  assert.notEqual(audioKey(pcm.subarray(1)), key);
  for (const i of [0, RATE * 15, pcm.length - 1]) {
    const other = pcm.slice(); other[i]++;
    assert.notEqual(audioKey(other), key);
  }
});

test("波形の照合は音量や先頭の小さなずれを許し、逆再生や一部分の差し替えを断る", () => {
  const pcm = Int16Array.from({ length: RATE * 36 }, (_, i) => (1000 + Math.floor(i / 800) * 7919 % 20000) * Math.sin(i / 7));
  const saved = { peaks: peaksOf(pcm), duration: 36 };
  const next = new Int16Array(pcm.length + RATE / 2);
  next.set(pcm.map(x => x / 4), RATE * 0.033);
  assert.ok(similarRecording(saved, next));
  assert.ok(similarRecording(saved, pcm.subarray(RATE * 0.079)));
  assert.ok(!similarRecording(saved, pcm.subarray(RATE / 2 + 1)));
  const reverse = pcm.slice().reverse();
  assert.ok(!similarRecording(saved, reverse));
  const edited = pcm.slice();
  edited.set(reverse.subarray(RATE * 17, RATE * 19), RATE * 17);
  assert.ok(!similarRecording(saved, edited));
  assert.ok(!similarRecording({ duration: 36 }, pcm));
  for (const x of [pcm.subarray(0, RATE * 19), new Int16Array(pcm.length), new Int16Array(pcm.length).fill(1000)]) {
    assert.ok(!similarRecording({ duration: x.length / RATE, peaks: peaksOf(x) }, x));
  }
});

test("分け直しは録音が一致、波形が近い、別録音、旧履歴で照合不能を区別", () => {
  const pcm = Int16Array.from({ length: RATE * 30 }, (_, i) => (1000 + Math.floor(i / 800) * 7919 % 20000) * Math.sin(i / 7));
  const old = { peaks: peaksOf(pcm), duration: 30 }, saved = { ...old, audioKey: audioKey(pcm) };
  assert.equal(recordingMatch(saved, pcm), "same");
  assert.equal(recordingMatch(saved, pcm.map(v => v / 2)), "similar");
  assert.equal(recordingMatch(old, pcm), "similar");
  for (const r of [saved, old]) {
    assert.equal(recordingMatch(r, pcm.slice().reverse()), "different");
    assert.equal(recordingMatch(r, pcm.subarray(2 * RATE)), "different");
  }
  assert.equal(recordingMatch({ duration: 30 }, pcm), "unknown");
  const short = pcm.subarray(0, 5 * RATE);
  assert.equal(recordingMatch({ duration: 5, peaks: peaksOf(short) }, short), "unknown");
  assert.equal(recordingMatch({ duration: 5, audioKey: audioKey(short) }, short), "same");
});

test("再開時は直した文・単語・時刻を変えず、合計で最も長く重なる人を付ける", () => {
  const prefix = [{ start: 0, end: 5, text: "校正済み。New York", words: [{ start: 0.2, end: 4.8, text: "元" }], speaker: -1 },
    { start: 6, end: 7, text: "次。", words: [], speaker: -1 }];
  const turns = [{ start: 0, end: 2, speaker: 1 }, { start: 2, end: 3.6, speaker: 0 }, { start: 3.8, end: 5, speaker: 0 }, { start: 6, end: 7, speaker: 1 }];
  const original = structuredClone(prefix);
  const r = resumeSpeakers(prefix, [{ speaker: 0 }], turns, []);
  assert.deepEqual(r.ss, [{ ...prefix[0], speaker: 0 }, { ...prefix[1], speaker: 1 }, { speaker: 0 }]);
  assert.deepEqual(r.names, ["", ""]);
  assert.deepEqual(prefix, original);
});

test("再開を繰り返しても手で割り当てた話者と名前を保ち、統合した話者を続きに引き継ぐ", () => {
  const prefix = [1, 1, -1, 0].map((speaker, i) => ({ speaker, start: i, end: i + 1 }));
  const turns = prefix.map((s, i) => ({ ...s, speaker: [0, 1, 0, 2][i] }));
  const rest = [2, 1, 3].map(speaker => ({ speaker }));
  const r = resumeSpeakers(prefix, rest, turns, ["甲", "乙"]);
  assert.deepEqual(r.names, ["甲", "乙", ""]);
  assert.deepEqual(r.ss.map(s => s.speaker), [1, 1, 1, 0, 0, 1, 2]);
  assert.deepEqual(resumeSpeakers(r.ss.slice(0, 4), rest, turns, ["甲", "乙"]), r);
});

test("無音の位置が変わっても保存した境目から区切る。残りが19秒以下でも元と同じ", () => {
  const pcm = new Int16Array(RATE * 36).fill(5000), at = RATE * 20;
  const rest = [[at, RATE * 30], [RATE * 30, pcm.length]];
  assert.deepEqual(split(pcm).slice(2), rest);
  assert.deepEqual(split(pcm, at), rest);
  pcm.fill(0, RATE * 19.4, RATE * 19.9);
  assert.notEqual(split(pcm)[1][1], at);
  assert.deepEqual(split(pcm, at), rest);
  assert.deepEqual(split(pcm, pcm.length - 1), [[pcm.length - 1, pcm.length]]);
  assert.deepEqual(split(pcm, pcm.length), []);
  assert.deepEqual(split(pcm, pcm.length + 1), []);
  const last = [{ text: "声", start: 35.98, end: 36 }];
  assert.equal(appendWords([], null, last, ss => ss, 36).ss[0].end, 36);
});

test("隙間を埋めたあとの境目から何度再開しても、再認識する場所・語・時刻・通し番号が一致", async () => {
  const pcm = new Int16Array(RATE * 41).fill(5000);
  const run = async (resume, stop) => {
    const asr = new Asr(), pieces = [], words = [];
    let saved;
    asr.piece = async (_, a, b, id) => {
      pieces.push([a, b, id]);
      return [{ text: "声", start: a / RATE, end: b / RATE - (b - a > RATE * 6 ? 1.4 : 0), piece: id }];
    };
    const halt = new Error();
    try {
      await asr.run(pcm, (ws, done, cursor) => {
        words.push(...ws); saved = JSON.parse(JSON.stringify(cursor));
        if (stop && done < 1) throw halt;
      }, { resume });
    } catch (e) { if (e !== halt) throw e; }
    return { pieces, words, saved };
  };
  const full = await run(), first = await run(undefined, true), next = await run(first.saved, true), rest = await run(next.saved);
  assert.ok(first.saved.last < first.saved.offset / RATE && first.saved.level < 0);
  assert.ok(next.pieces.some(([a]) => a < first.saved.offset));
  for (const k of ["pieces", "words"]) assert.deepEqual([...first[k], ...next[k], ...rest[k]], full[k]);
  assert.deepEqual(rest.saved, full.saved);
});

test("塊をまたぐ置き換え、末尾の削除、連鎖する辞書でも文全体への一度の適用と一致", () => {
  const dict = compile([{ from: "会議", to: "打合せ" }, { from: "打合せ", to: "別の語" }, { from: "会", to: "" }]);
  const apply = ss => applyRules(ss, dict).ss;
  const words = [..."会議。会議中です。会議"].map((text, i) => ({ text, start: i, end: i + 0.3 }));
  let ss = [], tail = null;
  for (const w of words) ({ ss, tail } = appendWords(ss, tail, [w], apply));
  assert.deepEqual(ss, apply(sentences(words)));
  assert.equal(ss[0].text, "打合せ。");
  assert.deepEqual(appendWords(ss, null, [words[0]], apply).ss, ss);
});

for (const WorkerClient of [Asr, Diarizer]) test(`${WorkerClient.name}: 凍結後の応答を受け取り、通常の無応答は検出`, async t => {
  let now = 0, tick;
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", fn => { tick = fn; });
  const client = new WorkerClient();
  client.w = { postMessage() {}, terminate() {} };
  const call = () => client.call({}, "ready", client instanceof Asr ? 30000 : undefined);
  const first = call();
  now += 240000; tick();
  client.w.onmessage({ data: { type: "ready" } });
  assert.equal((await first).type, "ready");
  const second = call();
  for (let i = 0; i < (client instanceof Asr ? 30 : 180); i++) { now += 1000; tick(); }
  await assert.rejects(second, /応答しなくなりました/);
});
