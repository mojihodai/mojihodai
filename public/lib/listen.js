// 文の再生と入力待ちは同時に進まない。手動操作でどちらの予約も取り消せるようにする。
export function createListening(audio, play, changed) {
  let range = null, waiting = false, gap = false, timer;

  function cancel(stop = false) {
    clearTimeout(timer);
    if (stop && range) audio.pause();
    range = null; waiting = gap = false; changed();
  }

  function start(t) {
    clearTimeout(timer); waiting = gap = false;
    play(t); changed();
    if (range) check();
  }

  // timeupdate の間隔より短い文もある。シークや速度変更があっても実際の再生位置で判定する。
  function check() {
    if (!range || waiting || gap) return;
    clearTimeout(timer);
    const left = range.end - audio.currentTime;
    if (audio.ended || (!audio.seeking && left <= 0)) {
      audio.pause();
      if (!range.repeat) return cancel();
      gap = true; changed();
      timer = setTimeout(() => start(range.start), 250);
    } else if (audio.paused) cancel();
    else timer = setTimeout(check, Math.max(4, Math.min(100, left * 1000 / audio.playbackRate)));
  }

  function sentence(s, next, repeat) {
    const startAt = Math.max(0, s.start), end = Math.min(s.end + 0.12, next?.start ?? Infinity, audio.duration || Infinity);
    cancel(true);
    if (end <= startAt) return;
    range = { start: startAt, end, repeat };
    start(startAt);
  }

  function input(composing) {
    if (audio.paused && !waiting && !gap) return;
    clearTimeout(timer); gap = false; waiting = true;
    audio.pause(); changed();
    if (!composing) timer = setTimeout(() => {
      start(range?.repeat ? range.start : Math.max(range?.start ?? 0, audio.currentTime - 1));
    }, 1500);
  }

  return {
    sentence, check, input, cancel, rewind: () => start(Math.max(0, audio.currentTime - 2)),
    get waiting() { return waiting; },
    get active() { return waiting || gap || !audio.paused; },
    get limited() { return !!range; },
  };
}
