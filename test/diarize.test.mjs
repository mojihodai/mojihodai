import test from "node:test";
import assert from "node:assert/strict";
import { Diarizer } from "../public/lib/diarize.js";
import { decode } from "../public/lib/audio.js";

test("空のファイルは復号する前に知らせる", async () => {
  await assert.rejects(decode(new Blob()), { message: "ファイルが空です。" });
});

function setup(t, send) {
  const d = new Diarizer(), threads = [], pcm = new Int16Array(10);
  globalThis.self = { crossOriginIsolated: true };
  t.mock.getter(navigator, "hardwareConcurrency", () => 8);
  t.mock.method(console, "warn", () => {});
  d.load = async (_, signal, n) => {
    threads.push(n);
    d.w = { terminate() {}, postMessage(msg) { send(this, msg, n); } };
    await d.call({ type: "init" }, "ready");
  };
  return { d, threads, run: () => d.separate(pcm, null, () => {}) };
}

for (const phase of ["init", "run"]) test(`話者分けの ${phase} で応答が途絶えたら 1 スレッドで一度だけやり直す`, async t => {
  let timeout, now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { assert.equal(ms, 1000); timeout = fn; });
  const { d, threads, run } = setup(t, (w, m, n) => {
    if (m.type === phase && n > 1) {
      if (phase === "run") {
        const first = timeout;
        w.onmessage({ data: { type: "progress", done: 0.5 } });
        assert.notEqual(timeout, first);
      }
      for (let i = 0; i < 180; i++) { now += 1000; timeout(); }
    } else w.onmessage({ data: { type: m.type === "init" ? "ready" : "result", frames: 42 } });
  });
  await run();
  assert.deepEqual(threads, [4, 1]); assert.equal(d.result.frames, 42); assert.equal(d.w, null);
});

test("話者分けは再試行にも失敗したら打ち切る", async t => {
  const { threads, run } = setup(t, w => w.onerror({ message: "停止" }));
  await assert.rejects(run(), /停止/); assert.deepEqual(threads, [4, 1]);
});

test("話者分けを中止したときはやり直さない", async t => {
  const { d, threads, run } = setup(t, () => d.stop());
  await assert.rejects(run(), { aborted: true }); assert.deepEqual(threads, [4]);
});
