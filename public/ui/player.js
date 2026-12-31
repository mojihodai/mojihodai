// 画面の下の再生バー。波形を話者の色で塗り、押した所へ移動する。
import { $, setIcon, store } from "./dom.js";
import { clock } from "../lib/export.js";

const BUCKETS = 1600;
/** 録音全体を BUCKETS 個の音の大きさ(0〜255)にまとめる */
export function peaksOf(pcm, n = Math.min(BUCKETS, Math.max(1, Math.floor(pcm.length / 800)))) {
  const out = new Uint8Array(n), step = pcm.length / n; let top = 1; const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0, c = 0; const b = Math.floor((i + 1) * step), k = Math.max(1, Math.floor(step / 400)); for (let j = Math.floor(i * step); j < b; j += k) { s += pcm[j] * pcm[j]; c++; } raw[i] = Math.sqrt(s / (c || 1)); }
  const sorted = [...raw].sort((a, b) => a - b); top = sorted[Math.floor(n * 0.97)] || 1; // 一瞬の大きな音に引きずられないように
  for (let i = 0; i < n; i++) out[i] = Math.round(255 * Math.min(1, raw[i] / top) ** 0.7);
  return out;
}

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
    redraw(); onTime(t, !audio.paused && until === Infinity); // 声や選んだ所だけを聞くときは、本文を追いかけない
  }
  const jump = (t, end = Infinity) => { if (!url) return; until = end; back = null; audio.currentTime = Math.max(0, Math.min(duration, t)); onMove(); tick(); }, seek = t => jump(t);
  const play = (t, end = Infinity) => { if (!url) return; t !== undefined ? jump(t, end) : (until = end); onMove(); audio.play().catch(e => e.name === "AbortError" || console.warn(e)); };
  const toggle = () => (audio.paused ? play() : audio.pause());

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
  audio.onplay = audio.onpause = () => { const on = !audio.paused; setIcon($("play"), on ? "pause" : "play"); $("play").setAttribute("aria-label", on ? "一時停止" : "再生"); $("play").title = `${on ? "一時停止" : "再生"}（スペース）`; tick(); };
  $("play").onclick = () => toggle(); $("clock").onclick = () => onClock(); $("back").onclick = () => seek(audio.currentTime - 5); $("fwd").onclick = () => seek(audio.currentTime + 5);
  $("rate").value = store.get("rate") || "1"; if (!$("rate").value) $("rate").value = "1";
  $("rate").onchange = () => { audio.playbackRate = audio.defaultPlaybackRate = +$("rate").value; store.set("rate", $("rate").value); };
  const point = e => { const r = wave.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * duration); };
  wave.onpointerdown = e => { if (e.button || !url) return; dragging = true; wave.setPointerCapture(e.pointerId); point(e); };
  wave.onpointermove = e => dragging && point(e); wave.onpointerup = wave.onpointercancel = () => (dragging = false);
  wave.onkeydown = e => { const d = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5, PageUp: 60, PageDown: -60 }[e.key]; if (d) seek(audio.currentTime + d); else if (e.key === "Home") seek(0); else if (e.key === "End") seek(duration); else return; e.preventDefault(); e.stopPropagation(); };
  new ResizeObserver(redraw).observe(wave); matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redraw);

  const api = {
    audio, seek, play, toggle, notice, get ready() { return !!url; }, get time() { return audio.currentTime; },
    /** file が null なら音声なし(保存した文字起こしを開いたとき) */
    open(file) {
      audio.pause(); if (url) URL.revokeObjectURL(url); url = file ? URL.createObjectURL(file) : null;
      if (url) { audio.src = url; audio.playbackRate = audio.defaultPlaybackRate = +$("rate").value; } else { audio.removeAttribute("src"); audio.load(); }
      $("controls").hidden = !url; notice(); tick();
    },
    show(next) { ({ ss, peaks, duration } = next); tick(); },
    /** 同じ話者の声から、聞き分けやすい長さの文を選んで再生する */
    sample(k) {
      const from = audio.paused ? audio.currentTime : null, own = ss.filter(s => s.speaker === k), s = own.find(s => s.end - s.start >= 3 && s.end - s.start <= 12) || own.reduce((m, s) => (!m || s.end - s.start > m.end - m.start ? s : m), null);
      if (s) { play(s.start, Math.min(s.end, s.start + 8)); back = from; }
    },
  };
  return api;
}
