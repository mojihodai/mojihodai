// タブが凍結されると、復帰直後に期限を過ぎたタイマーが動く。
// 表示中にタイマーが動いた時間だけ数える。戻り値で監視をやめる。
export function watch(ms, timeout) {
  let t, last = performance.now();
  const tick = () => {
    const now = performance.now(), elapsed = now - last; last = now;
    if (!globalThis.document?.hidden && elapsed < 2500) ms -= elapsed;
    if (ms <= 0) return timeout();
    t = setTimeout(tick, Math.min(ms, 1000));
  };
  t = setTimeout(tick, Math.min(ms, 1000));
  return () => clearTimeout(t);
}
