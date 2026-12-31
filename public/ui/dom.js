// 画面の部品で共通に使う小さな道具
export const $ = id => document.getElementById(id);
export const el = (tag, props = {}, ...kids) => {
  const { data, attr, ...rest } = props, e = Object.assign(document.createElement(tag), rest);
  Object.assign(e.dataset, data); for (const [k, v] of Object.entries(attr || {})) e.setAttribute(k, v);
  e.append(...kids); return e;
};
const SVG = "http://www.w3.org/2000/svg";
export const icon = name => {
  const s = document.createElementNS(SVG, "svg"), u = document.createElementNS(SVG, "use");
  s.setAttribute("class", "i"); s.setAttribute("aria-hidden", "true"); u.setAttribute("href", `#i-${name}`); s.append(u); return s;
};
export const setIcon = (button, name) => button.querySelector("use").setAttribute("href", `#i-${name}`);

/** localStorage。使えない環境では何も覚えない */
export const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  remove: k => { try { localStorage.removeItem(k); } catch {} },
};

export const num = n => n.toLocaleString("ja-JP");
/** 「1時間2分」「3分20秒」 */
export const span = t => {
  t = Math.floor(t); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return h ? `${h}時間${m ? `${m}分` : ""}` : m ? `${m}分${s ? `${s}秒` : ""}` : `${s}秒`;
};

/**
 * 画面の下に短い知らせを出す。actions は [文言, 押したときの処理, 別の行に添える説明(任意)]。
 * 操作できるものは長めに出し、触れている間は消さない。
 */
let closeToast = null;
/** 知らせを一番上に出す。開いている dialog の外は押せなくなるので、その中へ移す */
function lift() {
  const box = $("toasts"), host = document.querySelector("dialog[open]") || document.body; if (box.matches(":popover-open")) box.hidePopover();
  if (box.parentNode !== host) host.append(box); if (box.children.length) box.showPopover();
}
document.addEventListener("close", e => { if (e.target.contains($("toasts"))) lift(); }, true);
/** 出ている知らせを消す(古い「元に戻す」が別の変更に効かないように) */
export const quiet = () => closeToast?.();
export function toast(text, ...actions) {
  const box = $("toasts"), t = el("div", { className: "toast" }, el("span", { textContent: text })); let timer;
  const close = () => { clearTimeout(timer); t.remove(); if (closeToast === close) closeToast = null; if (!box.children.length && box.matches(":popover-open")) box.hidePopover(); };
  const wait = () => { clearTimeout(timer); timer = setTimeout(close, actions.length ? 9000 : 3500); };
  for (const [label, run, hint] of actions) {
    const button = el("button", { type: "button", textContent: label, onclick: () => { close(); run(); } });
    t.append(hint ? el("div", { className: "offer" }, el("span", { textContent: hint }), button) : button);
  }
  if (actions.length) { const x = el("button", { type: "button", className: "x", onclick: close, attr: { "aria-label": "閉じる" } }, icon("close")); t.append(x); }
  t.onpointerenter = t.onfocusin = () => clearTimeout(timer); t.onpointerleave = t.onfocusout = wait;
  quiet(); box.replaceChildren(t); // 1 度に 1 つだけ
  lift(); box.scrollTop = 0; wait(); closeToast = close;
}

/** 本文から消すときや、登録済みの言葉を変更するときの確認 */
export function ask(question, detail, label, run) {
  const box = $("confirm");
  $("question").textContent = question; $("detail").textContent = detail;
  $("accept").textContent = label; $("accept").onclick = () => { box.close(); run(); };
  box.showModal();
}

/** e の近くに box を置く。画面からはみ出さない */
export function place(box, rect, gap = 8) {
  const w = box.offsetWidth, h = box.offsetHeight, W = document.documentElement.clientWidth, v = window.visualViewport, dock = $("dock").getBoundingClientRect();
  const H = Math.min(dock.height ? dock.top : innerHeight, v && v.scale === 1 ? v.offsetTop + v.height : Infinity); // 再生バーと、画面上のキーボードに重ねない
  const below = rect.bottom + gap + h <= H, top = below ? rect.bottom + gap : rect.top - gap - h >= 8 ? rect.top - gap - h : Math.max(8, H - h - 8);
  box.style.left = `${Math.max(8, Math.min(W - w - 8, rect.left))}px`; box.style.top = `${top}px`;
}
