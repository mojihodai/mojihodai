import test from "node:test";
import assert from "node:assert/strict";
import { Asr, workerCount } from "../public/lib/asr.js";
import { level, recognized, toWords } from "../public/lib/chibi.js";
import { split } from "../public/lib/chunk.js";
import { RATE } from "../public/lib/audio.js";

test("level: 声量差を 6 dB まで縮め、最大 24 dB。無音と単独の声はそのまま", () => {
  const x = new Float32Array(50 * 320);
  assert.equal(level(x), x);
  x.fill(0.5, 0, 10 * 320);
  assert.equal(level(x), x);
  x.fill(0.0001, 10 * 320, 25 * 320); // 室内の暗騒音
  x.fill(0.05, 25 * 320);
  const y = level(x);
  assert.equal(y[0], x[0]);
  assert.ok(Math.abs(20 * Math.log10(y[0] / y.at(-1)) - 6) < 1e-5);
  assert.equal(x.at(-1), Math.fround(0.05));
  x.fill(0.005, 25 * 320);
  assert.ok(Math.abs(20 * Math.log10(level(x).at(-1) / x.at(-1)) - 24) < 1e-5);
  x.fill(0.22, 25 * 320);
  assert.equal(level(x), x);
});

test("toWords: フィラーを等分し、句読点は直前の終端。声の切れ目と後続字、録音端に収める", () => {
  const chars = Array.from("「えー、声だ。", (text, i) => ({
    text, tokenIndex: [0, 1, 1, 2, 3, 4, 5][i], fire: [0, 0.1, 0.1, 0.2, 0.8, 1, 1.4][i]
  }));
  const vad = new Uint8Array(30).fill(1, 0, 5);
  const ws = toWords({ chars }, 1.02, vad);
  assert.deepEqual(ws.map(w => [w.start, w.end]), [
    [0, 0], [0, 0.1], [0.1, 0.2], [0.2, 0.2], [0.8 - 0.2, 0.8], [0.8, 1.02], [1.02, 1.02]
  ]);
  assert.ok(ws.every(w => w.join));
  assert.deepEqual(toWords({ chars: [] }, 1), []);
  assert.equal(toWords({ chars: [chars[0]] }, 1)[0].end, 0);
});

test("小型端末、デスクトップ表示の iPad、コア数不明のときは 1 Worker", () => {
  const pc = { hardwareConcurrency: 8 };
  assert.equal(workerCount({ ...pc, userAgent: "Android" }), 1);
  assert.equal(workerCount({ ...pc, userAgentData: { mobile: true } }), 1);
  assert.equal(workerCount({ ...pc, platform: "MacIntel", maxTouchPoints: 5 }), 1);
  assert.equal(workerCount({}), 1);
  assert.equal(workerCount(pc), 2);
  assert.equal(workerCount({ hardwareConcurrency: 18 }), 3);
});

const pcm = new Int16Array(51 * RATE).fill(5000);
const chunks = split(pcm);
function mock(count, before = () => {}) {
  const asr = new Asr();
  asr.start = async n => {
    asr.workers = Array.from({ length: n }, () => ({ terminate() {} }));
    asr.w = asr.workers[0];
  };
  asr.start(count);
  asr.recognize = async (_, a, b, w) => {
    assert.ok(!w.busy);
    w.busy = true;
    await before(a, b, asr.workers.length);
    w.busy = false;
    const length = (b - a) / RATE;
    return { lead: 0, words: [{ text: "声", start: 0, end: length > 6 ? length - 1.4 : length, join: true }] };
  };
  return asr;
}
async function collect(asr, resume) {
  const rows = [];
  await asr.run(pcm, (...row) => rows.push(row), { resume });
  return rows;
}

test("後ろが先に終わっても、補完を含めて 1 Worker と文字・時刻・番号・再開位置が一致", async () => {
  const order = [], first = Promise.withResolvers();
  const multi = mock(3, async a => {
    if (!a) await first.promise;
    else first.resolve();
    order.push(a);
  });
  const one = mock(1), expected = await collect(one);
  assert.deepEqual(await collect(multi), expected);
  assert.notEqual(order[0], 0);
  assert.ok(one.recovered > 0);
  assert.equal(multi.recovered, one.recovered);
  assert.deepEqual(await collect(mock(2), structuredClone(expected[0][2])), expected.slice(1));
});

test("中止すると先読み中も全員停止し、確定した位置から再開できる", async () => {
  const started = [], rows = [];
  const asr = mock(2, (a, b) => { if (b - a > 6 * RATE) started.push(a); });
  await assert.rejects(asr.run(pcm, (...row) => { rows.push(row); asr.stop(); }), { aborted: true });
  assert.deepEqual(started, chunks.slice(0, 2).map(([a]) => a));
  assert.equal(asr.workers.length, 0);
  await asr.start(2);
  assert.deepEqual(rows.concat(await collect(asr, rows[0][2])), await collect(mock(1)));
});

test("処理中の中止は応答を待たず、直後の認識に古い結果を渡さない", async () => {
  const asr = new Asr();
  let stopped = 0;
  asr.workers = [1, 2].map(() => ({ terminate() { stopped++; }, postMessage() {} }));
  const previous = asr.run(pcm, () => assert.fail());
  asr.stop();
  assert.equal(stopped, 2);
  await assert.rejects(previous, { aborted: true });
});

for (const gap of [false, true]) test(`${gap ? "補完" : "先読み"}の失敗は 1 Worker で取り直し、未確定の塊も落とさない`, async t => {
  t.mock.method(console, "warn", () => {});
  let failed = false;
  const asr = mock(3, (a, b, n) => {
    if (failed) assert.equal(n, 1);
    if (n > 1 && (gap ? b - a < 6 * RATE : a === chunks[1][0])) {
      failed = true; throw new Error("故障");
    }
  });
  assert.deepEqual(await collect(asr), await collect(mock(1)));
  assert.ok(failed);
  assert.equal(asr.workers.length, 1);
  assert.deepEqual(asr.skipped, []);
});

test("取り直しても失敗した区間だけ飛ばし、3 区間連続なら中断", async t => {
  t.mock.method(console, "warn", () => {});
  const asr = mock(3, () => { throw new Error("故障"); }), rows = [];
  await assert.rejects(asr.run(pcm, ws => rows.push(ws), { recover: false }), /故障/);
  assert.deepEqual(rows, [[], []]);
  assert.deepEqual(asr.skipped, chunks.slice(0, 2).map(c => c.map(x => x / RATE)));
});

test("表示されない発火も抜け探しで使い、通常の「あの人」は残す", () => {
  const result = { text: "あの人", indices: [1, 2, 3], events: [[0.4], [0.9], [1.1], [1.3], [2.1]] };
  const ws = recognized(result, 2);
  assert.deepEqual(ws.map(w => w.text), ["", "あ", "の", "人", ""]);
  assert.equal(ws[0].start, 0.2);
  assert.equal(ws[0].end, 0.4 + 0.07);
  assert.equal(ws.at(-1).end, 2);
});

test("省いたフィラーを再認識せず、手前・後ろ・塊の境目にある別の声を補う。再開後も同じ", async () => {
  const audio = new Int16Array(RATE * 30).fill(5000);
  const run = async resume => {
    const asr = mock(2), gaps = [], rows = [];
    asr.recognize = async (_, a, b) => {
      const start = a / RATE, end = b / RATE;
      if (end - start < 6) {
        gaps.push([start, end]);
        return { lead: 0, words: [{ text: "声", start: 0, end: end - start }] };
      }
      const result = start === 0 ?
        { text: "前後", indices: [0, 2], events: [[1], [5], [8.8], [9.5]] } :
        { text: "続", indices: [0], events: [[2]] };
      return { lead: 0, words: recognized(result, end - start) };
    };
    await asr.run(audio, (ws, d, cursor) => rows.push([ws, cursor]), { resume });
    return { rows, gaps };
  };
  const { rows, gaps } = await run();
  assert.ok(rows.flatMap(([ws]) => ws).every(w => w.text));
  assert.equal(rows[0][1].last, 9.5 + 0.07);
  assert.ok(gaps.some(([a, b]) => a < 2 && b > 4));
  assert.ok(gaps.some(([a, b]) => a >= 5.07 && b > 8));
  assert.ok(gaps.some(([a, b]) => a >= 9.57 && a < 10 && b > 11));
  for (const [a, b] of gaps) for (const t of [5, 9.5]) assert.ok(b <= t - 0.2 || a >= t + 0.07);
  const next = await run(JSON.parse(JSON.stringify(rows[0][1])));
  assert.deepEqual(next.rows, rows.slice(1));
  assert.deepEqual(next.gaps, gaps.filter(([a]) => a >= 9.57));
});

test("フィラーだけの塊に文字を挿入しない", async () => {
  const asr = mock(1);
  let calls = 0;
  asr.recognize = async () => {
    calls++;
    return { lead: 0, words: recognized({ text: "", indices: [], events: [[0.6], [1.4]] }, 2) };
  };
  await asr.run(new Int16Array(2 * RATE).fill(5000), ws => assert.deepEqual(ws, []));
  assert.equal(calls, 1);
});

test("並列の初期化失敗は全員破棄し、1 Worker で続ける", async t => {
  t.mock.getter(navigator, "hardwareConcurrency", () => 8);
  t.mock.method(console, "warn", () => {});
  const previous = globalThis.Worker, workers = [];
  t.after(() => { if (previous) globalThis.Worker = previous; else delete globalThis.Worker; });
  globalThis.Worker = class {
    constructor() { this.index = workers.push(this); }
    terminate() { this.terminated = true; }
    postMessage() {
      if (this.index === 2) this.onerror({ message: "起動失敗" });
      else this.onmessage({ data: { type: "ready", heap: 1024 } });
    }
  };
  const asr = new Asr();
  asr.model = asr.vad = new ArrayBuffer(1);
  asr.runtime = { script: new Blob(), wasm: new ArrayBuffer(1) };
  await asr.load();
  assert.equal(asr.threads, 1);
  assert.equal(asr.heap, 1024);
  assert.ok(workers.length > 2 && workers.slice(0, -1).every(w => w.terminated));
  assert.equal(asr.w, workers.at(-1));
  asr.stop();
  assert.ok(workers.at(-1).terminated);
});

test("塊と補完の失敗をまとめ、再開前の区間を保持する。確定済みの位置は変えない", async t => {
  t.mock.method(console, "warn", () => {});
  const failed = [], fault = (a, b) => {
    if (a < 15 * RATE && b > 15 * RATE) {
      failed.push([a / RATE, b / RATE]); throw new Error("故障");
    }
  };
  const rows = await collect(mock(2, fault)), cursor = rows[1][2];
  assert.equal(failed.length, 4);
  assert.ok(!("skipped" in rows[0][2]));
  assert.ok(failed[2][0] < failed[0][0]);
  assert.deepEqual(cursor.skipped, [[failed[2][0], failed[0][1]]]);
  const asr = mock(1);
  assert.deepEqual(await collect(asr, cursor), rows.slice(2));
  assert.deepEqual(asr.skipped, cursor.skipped);
  const more = mock(1, a => { if (a === chunks[2][0]) throw new Error("別の故障"); });
  await more.run(pcm, () => {}, { resume: cursor, recover: false });
  assert.deepEqual(more.skipped, [...cursor.skipped, chunks[2].map(x => x / RATE)]);
  assert.equal(cursor.skipped.length, 1);
});
