// 本文の表示と編集。spans[i] と state.ss[i] は常に 1 対 1 に対応する。
import { $, el, place, store, toast } from "./dom.js";
import { createSearch } from "./search.js";
import { clock } from "../lib/export.js";
import { paragraphs, retime } from "../lib/transcript.js";
import { setSpeaker } from "../lib/edit.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)");

export function createEditor({ state, name, change, player, dictionary, learn }) {
  const out = $("out"), sel = $("sel"); let spans = [], drafts = [], editing = null, current = -1, pointer = false, timer;

  /* ---- 表示 ---- */
  const time = (t, onclick) => (!player.ready ? el("span", { className: "time", textContent: clock(t) }) : el("button", { type: "button", className: "time", textContent: clock(t), title: "ここから再生", attr: { "aria-label": `${clock(t)} から再生` }, onclick }));
  /** 文字起こしの途中で、できた文を足していく(まだ編集できない) */
  function draft(ss, from = drafts.length) {
    // 次の塊で表記や辞書の一致が変わる、未確定の末尾1文だけを差し替える。
    if (from < drafts.length) {
      const { e } = drafts.pop();
      if (current === from) current = -1;
      if (e.parentElement.childElementCount === 1) e.closest(".p").remove();
      else e.remove();
    }
    out.append(...paragraphs(ss).map(q => {
      const start = q[0].start, own = q.map(s => el("span", { textContent: s.text })), text = el("p", { className: "text" }, ...own); own.forEach((e, i) => drafts.push({ start: q[i].start, end: q[i].end, e }));
      return el("div", { className: "p" }, el("div", { className: "meta" }, time(start, () => player.play(start))), text);
    }));
  }

  function render(speakerAt) {
    if (editing) player.edit();
    editing = null; current = -1; hideSel(); spans = []; drafts = []; const many = state.names.length > 0;
    const choices = [...state.names.keys()].map(k => [k, name(k)]).concat([["new", "新しい話者"]]);
    out.classList.toggle("solo", !many);
    out.replaceChildren(...paragraphs(state.ss).map(q => {
      const at = spans.length, k = q[0].speaker, meta = el("div", { className: "meta" });
      if (many) {
        const who = el("select", { className: "who", title: "話者を変える", attr: { "aria-label": `${clock(q[0].start)} の発言の話者` } }, ...choices.map(([value, textContent]) => el("option", { value, textContent })));
        who.value = k; who.onchange = () => { finish(); const own = who.closest(".p").querySelectorAll(".s"), now = spans.indexOf(own[0]), n = now + own.length - 1; if (now < 0) return; give(now, 0, n, state.ss[n].text.length, who.value); }; meta.append(who);
      }
      meta.append(time(q[0].start, e => player.play(state.ss[spans.indexOf(e.currentTarget.closest(".p").querySelector(".s"))].start)));
      const own = q.map(s => el("span", { className: "s", textContent: s.text, tabIndex: -1 })), first = own[0]; spans.push(...own); if (!at) first.tabIndex = 0;
      return el("div", { className: `p${many ? ` k${k % 8}` : ""}` }, meta, el("p", { className: "text" }, ...own));
    }));
    at = null; now(player.time, !player.audio.paused);
    refresh();
    if (speakerAt !== undefined) focusSpeaker(speakerAt);
  }

  // 前の段落とまとまることがあるので、段落番号ではなく文から探す。
  const focusSpeaker = i => spans[i]?.closest(".p").querySelector(".who")?.focus({ preventScroll: true });

  /** 話者を [a の offsetA, b の offsetB) の範囲だけ変える。to が "new" なら新しい話者 */
  function give(a, offsetA, b, offsetB, to) {
    const k = to === "new" ? state.names.length : +to;
    const mark = change(() => {
      if (to === "new") state.names = [...state.names, ""];
      state.ss = setSpeaker(state.ss, { i: a, offset: offsetA }, { i: b, offset: offsetB }, k);
    });
    if (mark) {
      mark.speakerAt = a;
      focusSpeaker(state.ss[a].speaker === k ? a : a + 1);
    }
  }

  /* ---- 再生中の文 ---- */
  /** 本文が見えている範囲。上に貼り付く操作や進み具合と、下の再生バーに隠れる所を除く */
  function area() {
    const bottom = q => document.querySelector(q)?.getBoundingClientRect().bottom || 0;
    const dock = $("dock").getBoundingClientRect(), v = window.visualViewport;
    const top = Math.max(v?.offsetTop || 0, bottom("#tools"), bottom("#tools .actions"), bottom("#work"));
    const notice = !$("search").hidden && document.querySelector("body > #toasts:popover-open")?.getBoundingClientRect();
    const limit = notice && notice.top > top + 26 ? notice.top - 4 : innerHeight;
    return [top, Math.min(limit, dock.height ? dock.top : innerHeight, v ? v.offsetTop + v.height : innerHeight)];
  }
  let part = 0; // 再生中の文の、どのあたりを話しているか(0〜1)
  /** 見せたい範囲 [上, 下]。1 画面に収まらない長い文は、話しているあたりだけ */
  const range = (e, room) => { const r = e.getBoundingClientRect(); if (r.height <= room - 8) return [r.top, r.bottom]; const y = r.top + r.height * (e === at ? part : 0); return [Math.max(r.top, y - 30), Math.min(r.bottom, y + 50)]; };
  const visible = e => { const [top, end] = area(), [a, b] = range(e, end - top); return a >= top && b <= end; };
  let follow = store.get("follow") !== "0", away = false, hand = -1e9, moved = -1e9, at = null; // away: 自分で別の所へ動かした。hand: 最後に手で動かした時刻。at: 再生中(無音なら直前)の文
  const still = () => !editing && getSelection().isCollapsed;
  const goto = e => { moved = performance.now(); hand = -1e9; const [top, end] = area(), [a, b] = range(e, end - top); scrollBy({ top: (a + b - top - end) / 2, behavior: calm.matches ? "auto" : "smooth" }); };
  /** 再生中の文を追いかける。自分で動かしたあとは止め、戻るボタンを出す */
  function track(playing) {
    const seen = !at || !playing || !still() || visible(at); if (at && playing && seen && performance.now() - hand > 1500) away = false;
    if (!seen && follow && !away && performance.now() - moved > 900) goto(at);
    $("tonow").hidden = seen || (follow && !away);
  }
  const resume = () => { away = false; };
  const reveal = () => { resume(); if (at) goto(at); $("tonow").hidden = true; };
  const mode = on => { follow = on; $("follow").setAttribute("aria-pressed", on); };
  mode(follow); $("tonow").onclick = reveal;
  $("follow").onclick = () => { mode(!follow); store.set("follow", follow ? "1" : "0"); resume(); track(!player.audio.paused); toast(follow ? "自動スクロールをオンにしました" : "自動スクロールをオフにしました"); };
  for (const t of ["wheel", "touchmove"]) addEventListener(t, e => { if (!e.target.closest?.("#dock, dialog")) hand = performance.now(); }, { passive: true });
  addEventListener("keydown", e => { if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(e.key) && !e.target.closest?.("#dock, dialog, select, input")) hand = performance.now(); });
  addEventListener("pointerdown", e => { if (e.target === document.documentElement) hand = performance.now() + 4000; }); // スクロールバーをつかんだとき
  addEventListener("scroll", () => { const t = performance.now(); if (t - hand > 400) return; hand = Math.max(hand, t); if (!at || player.audio.paused) return; away = !visible(at); track(true); }, { passive: true }); // 指を離したあとの惰性も含める
  function now(t, playing) {
    const ss = drafts.length ? drafts : state.ss, es = drafts.length ? drafts.map(d => d.e) : spans; let a = 0, b = ss.length; while (a < b) { const m = (a + b) >> 1; ss[m].start <= t + 0.02 ? (a = m + 1) : (b = m); }
    const i = t > 0 && a && t < Math.min(ss[a - 1].end + 1, ss[a]?.start ?? Infinity) ? a - 1 : -1;
    if (i !== current) { es[current]?.classList.remove("now"); es[i]?.classList.add("now"); current = i; }
    at = t > 0 && a ? es[a - 1] : null; if (at) part = Math.min(1, (t - ss[a - 1].start) / Math.max(0.1, ss[a - 1].end - ss[a - 1].start)); track(playing);
  }

  /* ---- 編集 ---- */
  /** 要素の中の文字。改行(br や div)は空白 1 つとして数える */
  const raw = e => [...e.childNodes].map(n => (n.nodeName === "BR" ? " " : n.nodeType === 1 ? ` ${raw(n)}` : n.nodeValue)).join("");
  const plain = e => raw(e).replace(/\s+/g, " ").replace(/^ /, "");
  // 編集用の段や画面キーボードで隠れたカーソルを見せる。再生位置は追わない。
  function showCaret() {
    const g = getSelection(); if (!editing || !g.isCollapsed || !editing.e.contains(g.focusNode)) return;
    const [top, end] = area(), r = editing.e.getBoundingClientRect();
    const bottom = r.height + 16 <= end - top ? r.bottom : g.getRangeAt(0).getBoundingClientRect().bottom;
    if (bottom > end - 8) scrollBy(0, bottom - end + 8);
  }
  function begin(e, point) {
    if (editing?.e === e) return; finish(); const i = spans.indexOf(e); if (i < 0) return;
    let r = null; if (point) { const p = document.caretPositionFromPoint?.(point.x, point.y); if (p) { r = document.createRange(); r.setStart(p.offsetNode, p.offset); } else r = document.caretRangeFromPoint?.(point.x, point.y); }
    try { e.contentEditable = "plaintext-only"; } catch { e.contentEditable = "true"; }
    e.spellcheck = false; e.setAttribute("role", "textbox"); e.setAttribute("aria-label", "文を編集"); editing = { e, before: state.ss[i].text }; e.focus({ preventScroll: true });
    if (!r || !e.contains(r.startContainer)) { r = document.createRange(); r.selectNodeContents(e); r.collapse(false); } getSelection().removeAllRanges(); getSelection().addRange(r);
    player.edit(i); showCaret();
  }
  /** 編集中の文を確定する。DOM は作り直さない(押したボタンが消えないように) */
  function finish() {
    if (!editing) return; const { e, before } = editing; editing = null; player.edit();
    e.contentEditable = "false"; e.removeAttribute("contenteditable"); e.removeAttribute("role"); e.removeAttribute("aria-label");
    const i = spans.indexOf(e), text = plain(e).trim(); if (i < 0) return;
    if (text === before) { e.textContent = before; refresh(); return; }
    if (text) { change(() => { state.ss = state.ss.with(i, retime(state.ss[i], text)); }, { quiet: true }); e.textContent = text; learn(before, text); }
    else {
      const p = e.closest(".p"); spans[current]?.classList.remove("now"); current = -1; spans.splice(i, 1); e.remove(); const first = p.querySelector(".s"); if (!first) p.remove(); if (spans.length && !spans.some(s => !s.tabIndex)) spans[Math.min(i, spans.length - 1)].tabIndex = 0;
      change(() => { state.ss = state.ss.toSpliced(i, 1); }, { quiet: true });
      if (first) { const t = clock(state.ss[spans.indexOf(first)].start), time = p.querySelector(".time"); time.textContent = t; if (time.matches("button")) time.setAttribute("aria-label", `${t} から再生`); p.querySelector(".who")?.setAttribute("aria-label", `${t} の発言の話者`); }
    }
    refresh();
  }
  const cancel = () => { if (editing) { editing.e.textContent = editing.before; const e = editing.e; finish(); e.focus({ preventScroll: true }); } };
  const step = (e, d) => { const n = spans[spans.indexOf(e) + d]; if (n) { if (!visible(n)) n.scrollIntoView({ block: "center" }); } return n; };

  $("next").onclick = () => {
    if (!editing || editing.composing) return;
    const n = step(editing.e, 1); if (n) begin(n);
  };
  for (const type of ["compositionstart", "compositionend", "beforeinput", "input"]) out.addEventListener(type, ev => {
    if (ev.target !== editing?.e) return;
    if (type === "compositionstart" || type === "compositionend") editing.composing = type === "compositionstart";
    player.input(editing.composing || ev.isComposing);
    if (type === "input" && !editing.composing && !ev.isComposing) showCaret();
  });
  out.addEventListener("click", ev => { const e = ev.target.closest(".s"); if (e && getSelection().isCollapsed) begin(e, { x: ev.clientX, y: ev.clientY }); });
  out.addEventListener("focusin", ev => { if (ev.target.classList.contains("s")) { for (const s of out.querySelectorAll('.s[tabindex="0"]')) s.tabIndex = -1; ev.target.tabIndex = 0; } });
  // 速度を選ぶ間だけ select にフォーカスを貸す。
  const rate = $("rate");
  out.addEventListener("focusout", ev => {
    if (ev.target !== editing?.e) return;
    if (ev.relatedTarget !== rate) return finish();
    const g = getSelection(); if (g.rangeCount) editing.caret = g.getRangeAt(0).cloneRange();
  });
  rate.addEventListener("focusout", ev => { if (editing && ev.relatedTarget !== editing.e) finish(); });
  rate.addEventListener("change", () => {
    if (!editing || document.activeElement !== rate) return;
    const { e, caret } = editing; e.focus({ preventScroll: true });
    if (caret) { getSelection().removeAllRanges(); getSelection().addRange(caret); }
  });
  out.addEventListener("keydown", ev => {
    const e = ev.target; if (!e.classList.contains("s")) return; if (editing?.composing || ev.isComposing || ev.keyCode === 229) { if (ev.key === "Tab") ev.preventDefault(); return; }
    if (editing) {
      if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); if (ev.shiftKey && player.ready) $("repeat").click(); else player.toggle(true); }
      else if (ev.key === "Enter") { ev.preventDefault(); finish(); e.focus({ preventScroll: true }); }
      else if (ev.key === "Escape") { ev.preventDefault(); cancel(); }
      else if (ev.key === "Tab" && !ev.shiftKey && picked() && (usable() || (showSel(), usable()))) { ev.preventDefault(); held = picked(); usable().focus(); }
      else if (ev.key === "Tab") { const n = step(e, ev.shiftKey ? -1 : 1); if (n) { ev.preventDefault(); begin(n); } }
    } else if (ev.key === "Enter") { ev.preventDefault(); begin(e); }
    else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { const n = step(e, ev.key === "ArrowDown" ? 1 : -1); if (n) { ev.preventDefault(); n.focus({ preventScroll: true }); } }
  });

  /* ---- 選んだ言葉への操作 ---- */
  const offset = (e, node, at) => { const r = document.createRange(); r.setStart(e, 0); r.setEnd(node, at); return plain(r.cloneContents()).length; }; // 確定したあとの文での位置
  /** 選択範囲 → { a, from, b, to, text }。文の外にはみ出した分は切り落とす */
  function picked() {
    const g = getSelection(); if (!g.rangeCount || g.isCollapsed) return null; const r = g.getRangeAt(0);
    if (!out.contains(r.commonAncestorContainer) || document.body.dataset.view !== "result") return null;
    const hit = spans.filter(e => r.intersectsNode(e)); if (!hit.length) return null;
    let a = spans.indexOf(hit[0]), b = spans.indexOf(hit.at(-1)), from = hit[0].contains(r.startContainer) ? offset(hit[0], r.startContainer, r.startOffset) : 0, to = hit.at(-1).contains(r.endContainer) ? offset(hit.at(-1), r.endContainer, r.endOffset) : plain(spans[b]).length;
    if (from >= plain(spans[a]).length && a < b) { a++; from = 0; } if (!to && b > a) { b--; to = plain(spans[b]).length; }
    if (a === b && from >= to) return null;
    return { a, from, b, to, rect: r.getBoundingClientRect(), text: a === b ? plain(spans[a]).slice(from, to).trim() : null };
  }
  let held = null; // キーボードで操作へ移ったとき、選んでいた範囲を覚えておく
  const usable = () => !sel.hidden && [...sel.querySelectorAll("button")].find(b => b.offsetParent), hideSel = () => { clearTimeout(timer); sel.hidden = true; held = null; }, target = () => held || picked(), focus = i => spans[Math.min(i, spans.length - 1)]?.focus({ preventScroll: true });
  sel.addEventListener("keydown", ev => { if (ev.key === "Escape") { ev.preventDefault(); const h = held; hideSel(); if (!h) return; focus(h.a); // 選んでいた範囲に戻す
    const a = spans[h.a]?.firstChild, b = spans[h.b]?.firstChild; if (a && b) { const r = document.createRange(); r.setStart(a, Math.min(h.from, a.length)); r.setEnd(b, Math.min(h.to, b.length)); getSelection().removeAllRanges(); getSelection().addRange(r); } } });
  sel.addEventListener("focusout", ev => { if (held && !sel.contains(ev.relatedTarget)) hideSel(); });
  function showSel() {
    const p = picked(); if (!p) return hideSel();
    $("selfix").hidden = !p.text || [...p.text].length > 40; $("selplay").hidden = !player.ready; $("selwho").hidden = !state.names.length;
    $("selwho").replaceChildren(el("span", { className: "sub", textContent: "話者を変える" }), ...state.names.map((_, k) => el("button", { type: "button", className: `chip k${k % 8}`, textContent: name(k), title: `${name(k)}にする`, onclick: () => assign(k) })), el("button", { type: "button", className: "chip", textContent: "新しい話者", onclick: () => assign("new") }));
    sel.hidden = false; if (!usable()) return hideSel(); place(sel, p.rect);
  }
  function assign(k) { const p = target(); if (!p) return; finish(); getSelection().removeAllRanges(); hideSel(); give(p.a, p.from, p.b, Math.min(p.to, state.ss[p.b].text.length), k); }
  const later = () => { clearTimeout(timer); timer = setTimeout(() => pointer || showSel(), 180); };
  document.addEventListener("selectionchange", () => { if (held) return; if (getSelection().isCollapsed) { clearTimeout(timer); hideSel(); } else later(); });
  addEventListener("pointerdown", () => (pointer = true), true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { pointer = false; if (!getSelection().isCollapsed) later(); }, true);
  addEventListener("scroll", () => { if (!sel.hidden && !held) { const p = picked(); p ? place(sel, p.rect) : hideSel(); } }, { passive: true });
  addEventListener("resize", () => { if (sel.hidden) return; const p = target(), r = !held && p?.rect; if (!p || (r && (r.bottom < 0 || r.top > innerHeight))) hideSel(); else place(sel, p.rect); });
  sel.onpointerdown = ev => ev.preventDefault(); // 選択を残す
  $("selfix").onclick = () => { const p = target(); if (p) finder.show(p, true); };
  $("selplay").onclick = () => { const p = target(), keys = !!held; if (!p) return; hideSel(); if (keys) focus(p.a); const s = state.ss[p.a]; player.play(s.words.length && p.from ? timeAt(s, p.from) : s.start); };
  const timeAt = (s, at) => { let n = 0; for (const w of s.words) { if (w.space && n) n++; if (n + w.text.length > at) return w.start; n += w.text.length; } return s.start; };

  function highlight(key, hits) {
    if (!globalThis.CSS?.highlights || !globalThis.Highlight || !globalThis.StaticRange) return false;
    if (!hits.length) { CSS.highlights.delete(key); return true; }
    const layer = new Highlight();
    for (const { i, start, end } of hits) {
      const n = spans[i].firstChild;
      layer.add(new StaticRange({ startContainer: n, startOffset: start, endContainer: n, endOffset: end }));
    }
    CSS.highlights.set(key, layer); return true;
  }
  function refresh() { finder.refresh(); dictionary().refresh(); }
  const finder = createSearch({ state, player, dictionary, editor: {
    picked, finish, hideSel, area, highlight, span: i => spans[i],
    move(dy) { hand = performance.now(); away = true; scrollBy({ top: dy, behavior: "instant" }); },
  } });
  window.visualViewport?.addEventListener("resize", showCaret);

  return {
    closeSearch() { finder.close(); dictionary().close(); },
    fit: finder.fit, suggest: finder.suggest, highlight, revealHit: finder.revealHit, render, draft, finish, now, hideSel, clear: () => { finish(); spans = []; drafts = []; current = -1; at = null; away = false; $("tonow").hidden = true; out.replaceChildren(); },
    /** 再生中の文を画面に出す */
    reveal, resume, following: () => follow && !away && !!at && !player.audio.paused,
    get editing() { return !!editing; },
  };
}
