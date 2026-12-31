import { $, ask, num, quiet } from "./dom.js";
import { search, replacementHits, firstHit, stepHit } from "../lib/search.js";

export function createSearch({ state, player, editor, dictionary }) {
  const bar = $("search"), open = $("opensearch"), input = $("query"), hear = $("hearhit");
  const toggle = $("togglefix"), row = $("replacement"), to = $("fixto");
  const one = $("fixone"), all = $("fixgo"), wipe = $("fixwipe"), note = $("fixnote");
  const rule = () => ({ from: input.value.trim(), to: to.value.trim() });
  const viewport = window.visualViewport;
  let hits = [], at = -1, anchor, origin, picked, fallback, timer, composing = false;

  // 元に戻すときは、置き換える前に見ていた一致へ戻す。
  let positions = new WeakMap();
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
  function reveal(hit = hits[at]) {
    if (!hit) return;
    // 開いた直後は題名も見えている。狭ければ操作列を上に寄せてから測る。
    const [a, b] = editor.area();
    if (b - a < 52) editor.move((bar.hidden ? $("corrections") : bar).getBoundingClientRect().top - (viewport?.offsetTop || 0) - 6);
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
    const { from, to } = rule();
    const label = n ? `${at + 1} / ${n}` : !from ? "" : !row.hidden && from === to ? "同じ言葉です" : "見つかりません";
    $("found").textContent = label; $("found").classList.toggle("empty", !n && !!label);
    clearTimeout(timer);
    if (!composing) timer = setTimeout(() => {
      const status = $("searchstatus"), text = (n ? `${n}件中${at + 1}件目` : label) + (note.hidden ? "" : "。" + note.textContent);
      if (status.textContent !== text) status.textContent = text;
    }, 350);
    mark(); if (move) reveal();
  }
  function find(from, move = true) {
    const r = rule(), found = search(state.ss, r.from);
    hits = row.hidden ? found : replacementHits(state.ss, r);
    note.hidden = r.from === r.to || found.length === hits.length;
    if (!row.hidden) {
      const n = hits.length;
      one.disabled = all.disabled = !n || !r.to;
      all.textContent = `全${num(n)}か所を直す`;
      all.hidden = !!n && !r.to;
      wipe.hidden = !all.hidden;
    }
    at = !hits.length ? -1 : from ? firstHit(hits, from) : here();
    // 「山田さん」の入力途中で「山田」と同じになり、いったん0件になっても位置を保つ。
    anchor = hits[at] || from;
    editor.highlight("search", hits);
    update(move);
  }
  // 文の確定や作り直しでは、編集していた場所から画面を動かさない。
  function refresh() {
    if (bar.hidden) return;
    const p = positions.get(state.ss), r = rule();
    positions.delete(state.ss);
    if (p && !row.hidden && p.from === r.from && p.to === r.to) find(p.hit);
    else find(anchor, false);
  }
  const step = delta => { at = stepHit(hits, at, delta); if (hits[at]) anchor = hits[at]; update(true); };
  $("previoushit").onclick = () => step(-1);
  $("nexthit").onclick = () => step(1);
  hear.onclick = () => { if (hits[at]) { player.hear(hits[at].i); reveal(); } };

  function apply(single) {
    const r = rule(), hit = hits[at];
    if (!hit || composing || row.hidden) return;
    positions.set(state.ss, { ...r, hit });
    dictionary().replace(r, single ? hit : null);
    reveal();
  }
  one.onclick = () => apply(true);
  all.onclick = () => apply(false);
  wipe.onclick = () => {
    const before = state.ss, { from } = rule();
    ask("本文から消しますか？", `「${from}」をすべて消します。辞書には登録しません。`, `${num(hits.length)}か所から消す`, () => {
      if (before === state.ss && from === rule().from && !rule().to) apply(false);
      to.focus({ preventScroll: true });
    });
  };

  function fit() {
    const on = (!bar.hidden || !$("corrections").hidden) && viewport?.scale === 1 && document.body.dataset.view === "result";
    const top = on ? viewport.offsetTop : 0, gap = on ? Math.max(0, innerHeight - top - viewport.height) : 0;
    $("tools").classList.toggle("short", on && viewport.height < 360);
    $("tools").style.setProperty("--search-top", on ? `${top}px` : "");
    $("body").style.paddingBottom = gap ? `${gap}px` : "";
    $("toasts").style.setProperty("--keyboard", gap ? `${gap + 4}px` : "");
    if (on && bar.contains(document.activeElement)) {
      if (hits[at]) reveal();
      else if (document.activeElement.getBoundingClientRect().bottom > top + viewport.height) editor.move(bar.getBoundingClientRect().top - top - 6);
    }
  }
  new ResizeObserver(() => {
    if (!bar.hidden && hits[at] && !document.querySelector(".s[contenteditable]") && $("toasts").children.length) reveal();
  }).observe($("toasts"));
  viewport?.addEventListener("resize", fit);
  viewport?.addEventListener("scroll", fit);
  function close() {
    if (bar.hidden) return;
    bar.hidden = true; open.setAttribute("aria-expanded", "false");
    expand(false); note.hidden = true; positions = new WeakMap();
    to.value = input.value = $("found").textContent = $("searchstatus").textContent = "";
    hits = []; at = -1; composing = false; anchor = picked = origin = null; clearTimeout(timer);
    editor.highlight("search", []); mark(); fit();
  }
  function expand(on) {
    row.hidden = !on; toggle.hidden = on; toggle.setAttribute("aria-expanded", on);
    $("searchlabel").textContent = on ? "検索のみ" : "検索・置き換え";
    open.setAttribute("aria-label", on ? "検索のみに切り替える" : "検索・置き換え");
  }
  function toggleRow() {
    expand(row.hidden);
    (row.hidden ? input : to).focus({ preventScroll: true });
    find(anchor); fit();
  }
  toggle.onclick = toggleRow;
  function show(p, fix = false, suggestion) {
    picked = null;
    editor.finish(); editor.hideSel(); getSelection().removeAllRanges();
    quiet(); dictionary().close();
    if (bar.hidden || p) origin = p?.a;
    if (p?.text && [...p.text].length <= 40) input.value = p.text;
    if (p || bar.hidden) to.value = "";
    if (suggestion) { input.value = suggestion.from; to.value = suggestion.to; anchor = null; }
    expand(fix);
    bar.hidden = false; open.setAttribute("aria-expanded", "true");
    (fix ? to : input).focus({ preventScroll: true }); if (!fix) input.select();
    find(p ? { i: p.a, start: p.from } : anchor); fit();
  }
  open.onpointerdown = () => { picked = editor.picked(); };
  open.onclick = () => row.hidden ? show(picked || editor.picked()) : toggleRow();
  $("closesearch").onclick = () => {
    const target = editor.span(origin) || open;
    close(); target.focus({ preventScroll: true });
  };
  input.oninput = () => {
    const hit = hits[at], [top, bottom] = editor.area(), r = hit && rect(hit);
    find(r && r.bottom > top && r.top < bottom ? hit : null);
  };
  to.oninput = () => find(anchor);
  for (const field of [input, to]) {
    field.addEventListener("compositionstart", () => { composing = true; clearTimeout(timer); });
    field.addEventListener("compositionend", () => { composing = false; update(false); });
  }
  addEventListener("keydown", e => {
    if (bar.hidden || e.defaultPrevented || document.body.dataset.view !== "result" || composing || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && !e.target.isContentEditable && !document.querySelector("dialog[open]")) { e.preventDefault(); row.hidden ? $("closesearch").click() : toggleRow(); }
    else if (e.target === input && e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.target === to && e.key === "Enter") { e.preventDefault(); one.click(); }
  });
  return { refresh, fit, close, show, suggest: r => show(null, true, r), revealHit: reveal };
}
