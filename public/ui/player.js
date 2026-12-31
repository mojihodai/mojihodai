// 画面の下の再生バー。波形を話者の色で塗り、押した所へ移動する。
import { $, setIcon, store } from "./dom.js";
import { createListening } from "../lib/listen.js";
import { clock } from "../lib/export.js";

export { peaksOf } from "../lib/audio.js";

export function createPlayer({ onTime, onClock, onFail, onMove }) {
  const audio = $("player"), wave = $("wave"), canvas = wave.firstElementChild, ctx = canvas.getContext("2d");
  let peaks = null, ss = [], duration = 0, url = null, queued = false, dragging = false, until = Infinity, back = null; // until: ここまで来たら止める。back: 止めたあと戻る位置

  function draw() {
    queued = false; const w = wave.clientWidth, h = wave.clientHeight, r = devicePixelRatio || 1; if (!w || !h) return;
    if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, w, h);
    const css = getComputedStyle(document.documentElement), plain = css.getPropertyValue("--sub"), color = Array.from({ length: 8 }, (_, k) => css.getPropertyValue(`--s${k}`));
    const n = Math.floor(w / 3), at = duration ? audio.currentTime / duration : 0; let j = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.floor((i * (peaks?.length || 0)) / n), b = Math.max(a + 1, Math.floor(((i + 1) * (peaks?.length || 0)) / n)); let v = 0;
      if (peaks) for (let k = a; k < b; k++) v = Math.max(v, peaks[k]);
      const t = ((i + 0.5) / n) * duration; while (j < ss.length - 1 && ss[j + 1].start <= t) j++;
      const s = ss[j], who = s && t >= s.start - 0.3 && t <= s.end + 0.3 ? s.speaker : -1, high = Math.max(2, (v / 255) * (h - 4));
      ctx.globalAlpha = (i + 0.5) / n <= at ? 1 : 0.72; ctx.fillStyle = who >= 0 ? color[who % 8] : plain; ctx.fillRect(i * 3, (h - high) / 2, 2, high);
    }
    ctx.globalAlpha = 1; ctx.fillStyle = css.getPropertyValue("--ink"); if (at > 0) ctx.fillRect(Math.min(w - 2, at * w), 0, 2, h);
  }
  const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  function tick() {
    const t = audio.currentTime; if (t >= until) { until = Infinity; audio.pause(); if (back !== null) { audio.currentTime = back; back = null; } } $("now").textContent = clock(t); $("len").textContent = clock(duration);
    wave.setAttribute("aria-valuemax", Math.floor(duration)); wave.setAttribute("aria-valuenow", Math.floor(t)); wave.setAttribute("aria-valuetext", `${clock(t)} / ${clock(duration)}`);
    redraw(); onTime(t, !audio.paused && !listen.limited && until === Infinity); // 声や選んだ所だけを聞くときは、本文を追いかけない
  }
  function jump(t, end = Infinity) {
    if (!url) return;
    until = end; back = null;
    const to = Math.max(0, Math.min(duration, t));
    // 同じ所へのシークを重ねると、連打したときに読み込み待ちのままになることがある。
    if (!audio.seeking || Math.abs(to - audio.currentTime) > 0.001) audio.currentTime = to;
    onMove(); tick();
  }
  function start(t, end = Infinity) {
    if (!url) return;
    if (t !== undefined) jump(t, end);
    else { until = end; back = null; onMove(); }
    audio.play().catch(e => { if (e.name !== "AbortError") { listen.cancel(); console.warn(e); } });
  }
  const listen = createListening(audio, start, buttons);
  const bar = $("listen"), repeat = $("repeat");
  let index = -1, loop = store.get("repeat") === "1", resumeLoop = false;
  const release = () => { resumeLoop = false; listen.cancel(); };
  const seek = t => { release(); jump(t); };
  const play = (t, end) => { release(); start(t, end); };
  const stop = () => { audio.pause(); listen.cancel(); };
  function sentence(once = false) {
    if (!ss[index]) return;
    resumeLoop = !once && loop;
    listen.sentence(ss[index], ss[index + 1], resumeLoop);
  }
  function toggle(fromHead = false) {
    if (listen.active) stop();
    else if (index >= 0 && loop && (fromHead || resumeLoop)) sentence();
    else play(fromHead ? ss[index]?.start : undefined);
  }

  // ボタンを押しても本文からフォーカスを移さない。選択範囲と変換中の文字を保つ。
  $("controls").onpointerdown = e => { if (index >= 0 && !e.target.closest("select")) e.preventDefault(); };
  $("once").onclick = () => sentence(true);
  $("rewind").onclick = () => listen.rewind();
  repeat.setAttribute("aria-pressed", loop);
  repeat.onclick = () => {
    loop = !loop; repeat.setAttribute("aria-pressed", loop); store.set("repeat", loop ? "1" : "0");
    if (loop) sentence(); else listen.cancel(true);
  };

  const viewport = window.visualViewport;
  function lift() {
    const bottom = index >= 0 && viewport?.scale === 1 ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0;
    $("dock").style.bottom = bottom ? `${bottom}px` : "";
  }
  viewport?.addEventListener("resize", lift); viewport?.addEventListener("scroll", lift);
  function edit(i = -1) {
    index = url ? i : -1; resumeLoop = false; listen.cancel(true);
    bar.hidden = index < 0; lift();
    $("next").disabled = !ss[index + 1];
    if (index >= 0 && loop) sentence();
  }
  function buttons() {
    const on = listen.active, label = listen.waiting ? "自動再開をやめる" : on ? "一時停止" : "再生";
    $("waiting").hidden = !listen.waiting;
    setIcon($("play"), on ? "pause" : "play"); $("play").setAttribute("aria-label", label); $("play").title = index < 0 ? `${label}（スペース）` : label;
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) listen.cancel(true); });
  addEventListener("pagehide", () => listen.cancel(true));

  const none = $("noaudio").firstElementChild, missing = none.textContent;
  function notice(text = "", allow = false) {
    const label = $("attach").parentElement;
    label.classList.toggle("main", !!text);
    label.firstElementChild.textContent = text ? "選び直す" : "音声を選ぶ";
    none.textContent = text || missing;
    $("useaudio").hidden = !allow;
    $("noaudio").hidden = !!url && !text;
  }
  audio.onerror = () => { if (!url || !audio.getAttribute("src")) return; api.open(null); none.textContent = "この音声は、このブラウザでは再生できません。MP3かWAVのファイルを選ぶと再生できます。"; onFail(); };
  audio.ontimeupdate = tick;
  audio.onplay = audio.onpause = () => { listen.check(); buttons(); tick(); };
  audio.onended = audio.onratechange = audio.onseeked = listen.check;
  $("play").onclick = () => toggle(); $("clock").onclick = onClock; $("back").onclick = () => seek(audio.currentTime - 5); $("fwd").onclick = () => seek(audio.currentTime + 5);
  $("rate").value = store.get("rate") || "1"; if (!$("rate").value) $("rate").value = "1";
  $("rate").onchange = () => { audio.playbackRate = audio.defaultPlaybackRate = +$("rate").value; store.set("rate", $("rate").value); };
  const point = e => { const r = wave.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * duration); };
  wave.onpointerdown = e => { if (e.button || !url) return; dragging = true; wave.setPointerCapture(e.pointerId); point(e); };
  wave.onpointermove = e => dragging && point(e); wave.onpointerup = wave.onpointercancel = () => (dragging = false);
  wave.onkeydown = e => { const d = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5, PageUp: 60, PageDown: -60 }[e.key]; if (d) seek(audio.currentTime + d); else if (e.key === "Home") seek(0); else if (e.key === "End") seek(duration); else return; e.preventDefault(); e.stopPropagation(); };
  new ResizeObserver(redraw).observe(wave); matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redraw);

  const api = {
    audio, seek, play, toggle, stop, edit, notice, input: composing => { if (index >= 0 && until === Infinity) listen.input(composing); }, get ready() { return !!url; }, get time() { return audio.currentTime; },
    /** file が null なら音声なし(保存した文字起こしを開いたとき) */
    open(file) {
      edit(); until = Infinity; back = null; audio.pause(); if (url) URL.revokeObjectURL(url); url = file ? URL.createObjectURL(file) : null;
      if (url) { audio.src = url; audio.playbackRate = audio.defaultPlaybackRate = +$("rate").value; } else { audio.removeAttribute("src"); audio.load(); }
      $("controls").hidden = !url; notice(); tick();
    },
    show(next) { ({ ss, peaks, duration } = next); tick(); },
    /** 検索からの試し聞きは「この文を再生」と同じく 1 回だけ */
    hear(i) { if (url && ss[i]) { resumeLoop = false; listen.sentence(ss[i], ss[i + 1], false); } },
    /** 同じ話者の声から、聞き分けやすい長さの文を選んで再生する */
    sample(k) {
      const from = audio.paused ? audio.currentTime : null, own = ss.filter(s => s.speaker === k), s = own.find(s => s.end - s.start >= 3 && s.end - s.start <= 12) || own.reduce((m, s) => (!m || s.end - s.start > m.end - m.start ? s : m), null);
      if (s) { play(s.start, Math.min(s.end, s.start + 8)); back = from; }
    },
  };
  return api;
}
