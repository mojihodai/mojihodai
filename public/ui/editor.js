// 本文の表示と編集。spans[i] と state.ss[i] は常に 1 対 1 に対応する。
import { $, el, place } from "./dom.js";
import { clock } from "../lib/export.js";
import { paragraphs, retime } from "../lib/transcript.js";
import { setSpeaker } from "../lib/edit.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)");

export function createEditor({ state, name, change, player, openFix, learn }) {
  const out = $("out"), sel = $("sel"); let spans = [], drafts = [], editing = null, current = -1, pointer = false, timer;

  /* ---- 表示 ---- */
  const time = (t, onclick) => (!player.ready ? el("span", { className: "time", textContent: clock(t) }) : el("button", { type: "button", className: "time", textContent: clock(t), title: "ここから再生", attr: { "aria-label": `${clock(t)} から再生` }, onclick }));
  /** 文字起こしの途中で、できた文を足していく(まだ編集できない) */
  const draft = ss => out.append(...paragraphs(ss).map(q => {
    const start = q[0].start, text = el("p", { className: "text" }, el("span", { textContent: q.map(s => s.text).join("") })); drafts.push({ start, end: q.at(-1).end, e: text.firstChild });
    return el("div", { className: "p" }, el("div", { className: "meta" }, time(start, () => player.play(start))), text);
  }));

  function render() {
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
    now(player.time, false);
  }

  /** 話者を [a の offsetA, b の offsetB) の範囲だけ変える。to が "new" なら新しい話者 */
  function give(a, offsetA, b, offsetB, to) {
    change(() => { let k = +to; if (to === "new") { k = state.names.length; state.names = [...state.names, ""]; } state.ss = setSpeaker(state.ss, { i: a, offset: offsetA }, { i: b, offset: offsetB }, k); });
  }

  /* ---- 再生中の文 ---- */
  const visible = e => { const r = e.getBoundingClientRect(); return r.bottom > 120 && r.top < innerHeight - 100; };
  function now(t, playing, jump = false) {
    if (drafts.length) { for (const d of drafts) d.e.classList.toggle("now", t > 0 && t >= d.start && t < d.end + 0.5); return; }
    const ss = state.ss; let a = 0, b = ss.length; while (a < b) { const m = (a + b) >> 1; ss[m].start <= t + 0.02 ? (a = m + 1) : (b = m); }
    const i = t > 0 && a && t < Math.min(ss[a - 1].end + 1, ss[a]?.start ?? Infinity) ? a - 1 : -1; if (i === current && !jump) return;
    const old = spans[current], e = spans[i]; old?.classList.remove("now"); e?.classList.add("now");
    // 直前の文が見えていたときだけ追いかける(自分で別の所へ動かした人の邪魔をしない)
    if (e && playing && !editing && getSelection().isCollapsed && !visible(e) && (jump || !old || visible(old))) e.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" });
    if (i >= 0 || t === 0) current = i; else current = -1;
  }

  /* ---- 編集 ---- */
  /** 要素の中の文字。改行(br や div)は空白 1 つとして数える */
  const raw = e => [...e.childNodes].map(n => (n.nodeName === "BR" ? " " : n.nodeType === 1 ? ` ${raw(n)}` : n.nodeValue)).join("");
  const plain = e => raw(e).replace(/\s+/g, " ").replace(/^ /, "");
  function begin(e, point) {
    if (editing?.e === e) return; finish(); const i = spans.indexOf(e); if (i < 0) return;
    let r = null; if (point) { const p = document.caretPositionFromPoint?.(point.x, point.y); if (p) { r = document.createRange(); r.setStart(p.offsetNode, p.offset); } else r = document.caretRangeFromPoint?.(point.x, point.y); }
    try { e.contentEditable = "plaintext-only"; } catch { e.contentEditable = "true"; }
    e.spellcheck = false; e.setAttribute("role", "textbox"); e.setAttribute("aria-label", "文を編集"); editing = { e, before: state.ss[i].text }; e.focus({ preventScroll: true });
    if (!r || !e.contains(r.startContainer)) { r = document.createRange(); r.selectNodeContents(e); r.collapse(false); } getSelection().removeAllRanges(); getSelection().addRange(r);
  }
  /** 編集中の文を確定する。DOM は作り直さない(押したボタンが消えないように) */
  function finish() {
    if (!editing) return; const { e, before } = editing; editing = null;
    e.contentEditable = "false"; e.removeAttribute("contenteditable"); e.removeAttribute("role"); e.removeAttribute("aria-label");
    const i = spans.indexOf(e), text = plain(e).trim(); if (i < 0) return;
    if (text === before) { e.textContent = before; return; }
    if (text) { change(() => { state.ss = state.ss.with(i, retime(state.ss[i], text)); }, { quiet: true }); e.textContent = text; learn(before, text); }
    else {
      const p = e.closest(".p"); spans[current]?.classList.remove("now"); current = -1; spans.splice(i, 1); e.remove(); const first = p.querySelector(".s"); if (!first) p.remove(); if (spans.length && !spans.some(s => !s.tabIndex)) spans[Math.min(i, spans.length - 1)].tabIndex = 0;
      change(() => { state.ss = state.ss.toSpliced(i, 1); }, { quiet: true });
      if (first) { const t = clock(state.ss[spans.indexOf(first)].start), time = p.querySelector(".time"); time.textContent = t; if (time.matches("button")) time.setAttribute("aria-label", `${t} から再生`); p.querySelector(".who")?.setAttribute("aria-label", `${t} の発言の話者`); }
    }
  }
  const cancel = () => { if (editing) { editing.e.textContent = editing.before; const e = editing.e; finish(); e.focus({ preventScroll: true }); } };
  const step = (e, d) => { const n = spans[spans.indexOf(e) + d]; if (n) { if (!visible(n)) n.scrollIntoView({ block: "center" }); } return n; };

  out.addEventListener("click", ev => { const e = ev.target.closest(".s"); if (e && getSelection().isCollapsed) begin(e, { x: ev.clientX, y: ev.clientY }); });
  out.addEventListener("focusin", ev => { if (ev.target.classList.contains("s")) { for (const s of out.querySelectorAll('.s[tabindex="0"]')) s.tabIndex = -1; ev.target.tabIndex = 0; } });
  out.addEventListener("focusout", ev => { if (editing && ev.target === editing.e) finish(); });
  out.addEventListener("keydown", ev => {
    const e = ev.target; if (!e.classList.contains("s")) return; if (ev.isComposing || ev.keyCode === 229) { if (ev.key === "Tab") ev.preventDefault(); return; }
    if (editing) {
      if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); player.audio.paused ? player.play(state.ss[spans.indexOf(e)].start) : player.toggle(); }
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
    const p = picked(); if (!p || $("fix").matches(":popover-open")) return hideSel();
    $("selfix").hidden = !p.text || p.text.length > 40; $("selplay").hidden = !player.ready; $("selwho").hidden = !state.names.length;
    $("selwho").replaceChildren(el("span", { className: "sub", textContent: "話者を変える" }), ...state.names.map((_, k) => el("button", { type: "button", className: `chip k${k % 8}`, textContent: name(k), title: `${name(k)}にする`, onclick: () => assign(k) })), el("button", { type: "button", className: "chip", textContent: "新しい話者", onclick: () => assign("new") }));
    sel.hidden = false; if (!usable()) return hideSel(); place(sel, p.rect);
  }
  function assign(k) { const p = target(), keys = !!held; if (!p) return; finish(); getSelection().removeAllRanges(); hideSel(); give(p.a, p.from, p.b, Math.min(p.to, state.ss[p.b].text.length), k); if (keys) focus(p.a); }
  const later = () => { clearTimeout(timer); timer = setTimeout(() => pointer || showSel(), 180); };
  document.addEventListener("selectionchange", () => { if (held) return; if (getSelection().isCollapsed) { clearTimeout(timer); hideSel(); } else later(); });
  addEventListener("pointerdown", () => (pointer = true), true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { pointer = false; if (!getSelection().isCollapsed) later(); }, true);
  addEventListener("scroll", () => { if (!sel.hidden && !held) { const p = picked(); p ? place(sel, p.rect) : hideSel(); } }, { passive: true });
  addEventListener("resize", () => { if (sel.hidden) return; const p = target(), r = !held && p?.rect; if (!p || (r && (r.bottom < 0 || r.top > innerHeight))) hideSel(); else place(sel, p.rect); });
  sel.onpointerdown = ev => ev.preventDefault(); // 選択を残す
  $("selfix").onclick = () => { const p = target(); if (!p) return; finish(); hideSel(); openFix(p.text, p.rect, p); };
  $("selplay").onclick = () => { const p = target(), keys = !!held; if (!p) return; hideSel(); if (keys) focus(p.a); const s = state.ss[p.a]; player.play(s.words.length && p.from ? timeAt(s, p.from) : s.start); };
  const timeAt = (s, at) => { let n = 0; for (const w of s.words) { if (w.space && n) n++; if (n + w.text.length > at) return w.start; n += w.text.length; } return s.start; };

  return {
    render, draft, finish, now, picked, hideSel, focus, clear: () => { finish(); spans = []; drafts = []; current = -1; out.replaceChildren(); },
    /** 再生中の文を画面に出す */
    reveal: () => (drafts.length ? drafts.find(d => d.e.classList.contains("now"))?.e : spans[current])?.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" }),
    get editing() { return !!editing; },
    /** 置き換える所を本文に色で示す。find(text) は [{start, end}]。@returns 件数 */
    mark(find) {
      if (!globalThis.CSS?.highlights) return; if (!find) return void CSS.highlights.delete("find"); const rs = [];
      for (const e of spans) { const n = e.firstChild; if (n && rs.length < 20000) for (const m of find(e.textContent)) { const r = new StaticRange({ startContainer: n, startOffset: m.start, endContainer: n, endOffset: m.end }); rs.push(r); } }
      CSS.highlights.set("find", new Highlight(...rs));
    },
  };
}
