import { $ } from "./dom.js";
import { search, firstHit, stepHit } from "../lib/search.js";

export function createSearch({ state, player, editor }) {
  const bar = $("search"), open = $("opensearch"), input = $("query"), hear = $("hearhit");
  const viewport = window.visualViewport;
  let hits = [], at = -1, origin, picked, fallback, timer, composing = false;

  function rect({ i, start, end }) {
    const node = editor.span(i).firstChild, r = document.createRange();
    r.setStart(node, start); r.setEnd(node, end);
    return r.getBoundingClientRect();
  }
  // 長い文の途中からでも、見えている行以降を探す。
  function here() {
    const [top] = editor.area();
    let a = 0, b = hits.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (rect(hits[m]).bottom <= top) a = m + 1; else b = m;
    }
    return a === hits.length ? 0 : a;
  }
  function reveal() {
    const hit = hits[at]; if (!hit) return;
    // 開いた直後は題名も見えている。狭ければ操作列を上に寄せてから測る。
    const [a, b] = editor.area();
    if (b - a < 52) editor.move(bar.getBoundingClientRect().top - (viewport?.offsetTop || 0) - 6);
    const [top, bottom] = b - a < 52 ? editor.area() : [a, b], r = rect(hit);
    const height = bottom - top;
    const y = r.height <= height ? (r.top + r.bottom) / 2 : r.top + 12;
    editor.move(y - top - height / 2);
  }
  function mark() {
    fallback?.classList.remove("found"); fallback = null;
    const hit = hits[at];
    if (!editor.highlight("activehit", hit ? [hit] : []) && hit) {
      fallback = editor.span(hit.i); fallback.classList.add("found");
    }
  }
  function update(move) {
    const n = hits.length;
    hear.hidden = !player.ready;
    $("previoushit").disabled = $("nexthit").disabled = hear.disabled = !n;
    const label = n ? `${at + 1} / ${n}` : input.value.trim() ? "見つかりません" : "";
    $("found").textContent = label;
    clearTimeout(timer);
    if (!composing) timer = setTimeout(() => { $("searchstatus").textContent = n ? `${n}件中${at + 1}件目` : label; }, 350);
    mark(); if (move) reveal();
  }
  function find(from, move = true) {
    hits = search(state.ss, input.value);
    at = !hits.length ? -1 : from ? firstHit(hits, from) : here();
    editor.highlight("search", hits);
    update(move);
  }
  // 文の確定や作り直しでは、編集していた場所から画面を動かさない。
  const refresh = () => { if (!bar.hidden) find(hits[at], false); };
  const step = delta => { at = stepHit(hits, at, delta); update(true); };
  $("previoushit").onclick = () => step(-1);
  $("nexthit").onclick = () => step(1);
  hear.onclick = () => { if (hits[at]) { player.hear(hits[at].i); reveal(); } };

  function fit() {
    const on = !bar.hidden && viewport?.scale === 1 && document.body.dataset.view === "result";
    const top = on ? viewport.offsetTop : 0, gap = on ? Math.max(0, innerHeight - top - viewport.height) : 0;
    // キーボードで狭くなったら、上の操作列は流して検索欄だけを残す。
    const lift = on && viewport.height < 360 ? bar.offsetTop - 6 : 0;
    $("tools").style.setProperty("--search-top", on ? `${top - lift}px` : "");
    $("body").style.paddingBottom = gap ? `${gap}px` : "";
    if (on && bar.contains(document.activeElement)) reveal();
  }
  viewport?.addEventListener("resize", fit);
  viewport?.addEventListener("scroll", fit);
  function close() {
    if (bar.hidden) return;
    bar.hidden = true; open.setAttribute("aria-expanded", "false");
    input.value = $("found").textContent = $("searchstatus").textContent = "";
    hits = []; at = -1; composing = false; picked = origin = null; clearTimeout(timer);
    editor.highlight("search", []); mark(); fit();
  }
  open.onpointerdown = () => { picked = editor.picked(); };
  open.onclick = () => {
    const p = picked || editor.picked(); picked = null;
    editor.finish(); editor.hideSel(); getSelection().removeAllRanges();
    if (bar.hidden || p) origin = p && editor.span(p.a);
    if (p?.text && [...p.text].length <= 40) input.value = p.text;
    bar.hidden = false; open.setAttribute("aria-expanded", "true");
    input.focus({ preventScroll: true }); input.select();
    find(p ? { i: p.a, start: p.from } : hits[at]); fit();
  };
  $("closesearch").onclick = () => {
    const target = origin?.isConnected ? origin : open;
    close(); target.focus({ preventScroll: true });
  };
  input.oninput = () => {
    const hit = hits[at], [top, bottom] = editor.area(), r = hit && rect(hit);
    find(r && r.bottom > top && r.top < bottom ? hit : null);
  };
  input.addEventListener("compositionstart", () => { composing = true; clearTimeout(timer); });
  input.addEventListener("compositionend", () => { composing = false; update(false); });
  addEventListener("keydown", e => {
    if (bar.hidden || e.defaultPrevented || document.body.dataset.view !== "result" || composing || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && !e.target.isContentEditable && !document.querySelector("dialog[open], #fix:popover-open")) { e.preventDefault(); $("closesearch").click(); }
    else if (e.target === input && e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  });
  $("fix").addEventListener("toggle", e => {
    if (bar.hidden) return;
    if (e.newState === "open") {
      editor.highlight("search", []); editor.highlight("activehit", []); fallback?.classList.remove("found");
    } else refresh();
  });
  return { refresh, close };
}
