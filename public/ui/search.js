import { $, num, store } from "./dom.js";
import { search, replacementHits, firstHit, stepHit } from "../lib/search.js";

export function createSearch({ state, player, editor, replace }) {
  const bar = $("search"), open = $("opensearch"), input = $("query"), hear = $("hearhit");
  const toggle = $("togglefix"), row = $("replacement"), to = $("fixto"), keep = $("fixkeep");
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
    if (!composing) timer = setTimeout(() => { $("searchstatus").textContent = (n ? `${n}件中${at + 1}件目` : label) + (note.hidden ? "" : "。" + note.textContent); }, 350);
    mark(); if (move) reveal();
  }
  function find(from, move = true) {
    const r = rule(), found = search(state.ss, r.from);
    hits = row.hidden ? found : replacementHits(state.ss, r);
    note.hidden = found.length === hits.length;
    if (!note.hidden) note.textContent = r.from === r.to ? "同じ言葉です" : "英単語の途中や直した表記などは除きます";
    if (!row.hidden) {
      const n = hits.length;
      one.disabled = !n || !r.to;
      all.disabled = !r.from || !r.to || r.from === r.to || (!n && !keep.checked);
      all.textContent = !n && keep.checked ? "辞書に登録する" : `すべて（${num(n)}か所）`;
      all.hidden = !!n && !r.to;
      wipe.hidden = !all.hidden; wipe.textContent = `${num(n)}か所から消す`;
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

  keep.checked = store.get("fixkeep") === "1";
  keep.onchange = () => { store.set("fixkeep", keep.checked ? "1" : "0"); find(anchor); };
  function apply(single) {
    const r = rule(), hit = hits[at];
    if (hit) positions.set(state.ss, { ...r, hit });
    replace(r, !!r.to && keep.checked, single ? hit : null);
    reveal();
  }
  one.onclick = () => apply(true);
  all.onclick = wipe.onclick = () => apply(false);

  function fit() {
    const on = !bar.hidden && viewport?.scale === 1 && document.body.dataset.view === "result";
    const top = on ? viewport.offsetTop : 0, gap = on ? Math.max(0, innerHeight - top - viewport.height) : 0;
    // 狭い画面で3段になるときも、上の操作列は流して検索バーを残す。
    $("tools").classList.toggle("short", on && viewport.height < 360);
    const lift = on && (viewport.height < 360 || (!row.hidden && innerWidth <= 540)) ? bar.offsetTop - 6 : 0;
    $("tools").style.setProperty("--search-top", on ? `${top - lift}px` : "");
    $("body").style.paddingBottom = gap ? `${gap}px` : "";
    if (on && bar.contains(document.activeElement)) {
      if (hits[at]) reveal();
      else if (document.activeElement.getBoundingClientRect().bottom > top + viewport.height) editor.move(bar.getBoundingClientRect().top - top - 6);
    }
  }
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
    row.hidden = !on; toggle.setAttribute("aria-expanded", on);
  }
  toggle.onclick = () => {
    expand(row.hidden);
    (row.hidden ? input : to).focus({ preventScroll: true });
    find(anchor); fit();
  };
  function show(p, fix = false) {
    picked = null;
    editor.finish(); editor.hideSel(); getSelection().removeAllRanges();
    if (bar.hidden || p) origin = p?.a;
    if (p?.text && [...p.text].length <= 40) input.value = p.text;
    if (p || bar.hidden) to.value = "";
    expand(fix);
    bar.hidden = false; open.setAttribute("aria-expanded", "true");
    (fix ? to : input).focus({ preventScroll: true }); if (!fix) input.select();
    find(p ? { i: p.a, start: p.from } : anchor); fit();
  }
  open.onpointerdown = () => { picked = editor.picked(); };
  open.onclick = () => show(picked || editor.picked());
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
    if (e.key === "Escape" && !e.target.isContentEditable && !document.querySelector("dialog[open]")) { e.preventDefault(); $("closesearch").click(); }
    else if (e.target === input && e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.target === to && e.key === "Enter") { e.preventDefault(); one.click(); }
  });
  return { refresh, close, show };
}
