import test from "node:test";
import assert from "node:assert/strict";
import { createListening } from "../public/lib/listen.js";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const starts = [], audio = { currentTime: 0, paused: true, duration: 30, playbackRate: 1, pause() { this.paused = true; } };
  const listen = createListening(audio, time => { starts.push(time); audio.currentTime = time; audio.paused = false; }, () => {});
  return { audio, starts, listen, wait: ms => t.mock.timers.tick(ms) };
}

test("1回だけ聞く。次の文や音声の終わりを越えて余韻を足さない", t => {
  const { audio, starts, listen, wait } = setup(t);
  listen.sentence({ start: 0, end: 0.02 }, { start: 0.04 }, false);
  audio.currentTime = 0.04; wait(40);
  assert.ok(audio.paused && !listen.active);
  wait(2000); assert.deepEqual(starts, [0]);
  listen.sentence({ start: 29, end: 29.98 }, null, false);
  audio.currentTime = 30; listen.check(); assert.ok(audio.paused);
});

test("速度変更、シーク中の古い時刻、短い文のくり返しと間の手動停止", t => {
  const { audio, starts, listen, wait } = setup(t);
  listen.sentence({ start: 0, end: 0 }, null, true);
  audio.playbackRate = 2; audio.seeking = true; audio.currentTime = 4; listen.check();
  assert.ok(!audio.paused);
  audio.seeking = false; audio.currentTime = 0; listen.check();
  audio.currentTime = 0.12; wait(60);
  assert.ok(audio.paused && listen.active);
  wait(249); assert.equal(starts.length, 1);
  wait(1); assert.deepEqual(starts, [0, 0]);
  audio.currentTime = 0.12; listen.check(); listen.cancel(true); wait(1000);
  assert.equal(starts.length, 2);
  listen.sentence({ start: 0, end: 0 }, { start: 0 }, true); wait(1000);
  assert.equal(starts.length, 2);
});

test("通常再生は最後の入力から1.5秒後に1秒戻る。停止中には予約しない", t => {
  const { audio, starts, listen, wait } = setup(t);
  listen.input(false); wait(2000); assert.equal(starts.length, 0);
  audio.paused = false; audio.currentTime = 6; listen.input(false);
  assert.ok(audio.paused && listen.waiting);
  wait(1400); listen.input(false); wait(1499); assert.ok(audio.paused);
  wait(1); assert.deepEqual(starts, [5]);
  listen.input(false); listen.cancel(); wait(2000); assert.ok(audio.paused);
});

test("変換中は待ち、くり返しは文頭から。別の文や手動操作に古い予約を持ち越さない", t => {
  const { audio, starts, listen, wait } = setup(t);
  listen.sentence({ start: 2, end: 5 }, null, true);
  audio.currentTime = 4; listen.input(false); wait(500); listen.input(true); wait(3000);
  assert.ok(audio.paused && listen.waiting);
  listen.input(false); wait(1500); assert.deepEqual(starts, [2, 2]);
  listen.input(false); listen.sentence({ start: 7, end: 8 }, null, true);
  wait(2000); assert.deepEqual(starts, [2, 2, 7]);
  listen.input(false); listen.rewind(); wait(2000);
  assert.deepEqual(starts, [2, 2, 7, 5]);
  listen.input(false); listen.cancel(true); wait(3000); assert.ok(audio.paused && !listen.active);
});

test("音声末尾で止まったときもくり返し、間に入力したら再開を待つ", t => {
  const { audio, starts, listen, wait } = setup(t);
  listen.sentence({ start: 29, end: 30 }, null, true);
  audio.ended = audio.paused = true; audio.currentTime = 30; listen.check();
  listen.input(false); wait(1499); assert.deepEqual(starts, [29]);
  audio.ended = false; wait(1); assert.deepEqual(starts, [29, 29]);
});
