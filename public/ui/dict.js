// 置き換え辞書の画面と、その場での置き換え
import { $, el, icon, num, place, store, toast } from "./dom.js";
import { clock } from "../lib/export.js";
import { retime } from "../lib/transcript.js";
import { applyRules, compile, keyOf, matches, mergeRules, parseRules, readTable, splitFrom, toCsv } from "../lib/dict.js";

const KEY = "rules", OLD = "dict"; // OLD は「誤り=正しい表記」のテキストで保存していた版
function load() {
  const seen = new Set(), first = x => { if (typeof x?.from !== "string" || !x.from.trim() || typeof x.to !== "string") return false; const k = keyOf(x.from); return !seen.has(k) && seen.add(k); }; // 同じ言葉は、これまで効いていた先のものを残す
  try { const r = JSON.parse(store.get(KEY)); if (Array.isArray(r)) return r.filter(first).map(({ from, to }) => ({ from, to })); } catch {}
  return parseRules(store.get(OLD) || "").rules;
}

export function createDict({ state, change, editor, download }) {
  let rules = load(), made = compile(rules);
  const open = () => document.body.dataset.view === "result", tell = text => ($("dictnote").textContent = [text, lost && LOST].filter(Boolean).join(" "));
  let src = null, turn = 0; // まとめて登録で確かめている内容 { text, name, file, head, swap, wipe }。turn は選び直すたびに進める
  let lost = false; const LOST = "この端末に辞書を保存できませんでした。CSVで保存してください。", kept_ = () => (lost ? `。${LOST}` : "。辞書にも登録しました");

  let last = store.get(KEY), base = rules; // 最後に読み書きした文字と、そのときの中身
  function save() { const s = JSON.stringify(rules); lost = !store.set(KEY, s); if (!lost) { last = s; base = rules; store.remove(OLD); } }
  function set(next, { draw = true } = {}) {
    rules = next; made = compile(rules); save(); if (lost) tell("");
    badge(); if (draw) list(); else counts(); if (src) check();
  }
  const badge = () => { $("dict").classList.toggle("some", rules.length > 0); $("dictcount").textContent = num(rules.length); $("dictcount").hidden = !rules.length; $("listhead").textContent = `登録した言葉${rules.length ? `（${num(rules.length)}件）` : ""}`; };
  /** 別のタブで変わっていれば取り込む。変わっていたら true */
  function sync() {
    const now = store.get(KEY); if (now === null || now === last) return false; const theirs = load(); last = now;
    if (lost) { // 保存できていない変更は、相手の内容に重ねる
      const index = rs => new Map(rs.map(r => [keyOf(r.from), r])), was = index(base), mine = index(rules), out = index(theirs); base = theirs;
      for (const [k, r] of was) if (!mine.has(k) && out.get(k)?.to === r.to) out.delete(k);
      for (const [k, r] of mine) if (was.get(k)?.to !== r.to || was.get(k).from !== r.from) out.set(k, r);
      rules = [...out.values()]; save();
    } else rules = base = theirs;
    made = compile(rules); badge(); if ($("dict").open) list(); if (src) check(); return true;
  }
  /** 登録する。undo は、いま登録した分だけを元に戻す(そのあとに変えたものは残す) */
  const add = rs => {
    sync(); const old = new Map(rules.map(r => [keyOf(r.from), r])), mine = new Map(rs.map(r => [keyOf(r.from), r])), r = mergeRules(rules, rs); set(r.rules);
    r.undo = () => { sync(); set(rules.flatMap(x => { const k = keyOf(x.from), m = mine.get(k); if (!m || m.from !== x.from || m.to !== x.to) return [x]; const o = old.get(k); return o ? [o] : []; })); };
    return r;
  };

  /* ---- 辞書の画面 ---- */
  function list() {
    const q = $("dictfind").value.trim().toLowerCase(), shown = rules.filter(r => !q || r.from.toLowerCase().includes(q) || r.to.toLowerCase().includes(q));
    $("dictfind").hidden = rules.length < 10; $("dictempty").hidden = rules.length > 0; $("dictcsv").hidden = !rules.length;
    $("dictlist").replaceChildren(...shown.map(rule => {
      const field = (key, label) => {
        const i = el("input", { value: rule[key], spellcheck: false, attr: { "aria-label": label } });
        i.onchange = () => { const v = i.value.trim(), next = { ...rule, [key]: v }, at = rules.indexOf(rule); if (at < 0) return;
          if (!next.from || next.from === next.to || rules.some((r, k) => k !== at && keyOf(r.from) === keyOf(next.from))) { i.value = rule[key]; tell(next.from && next.from !== next.to ? `「${next.from}」はすでに登録されています。` : "左右で違う言葉を入れてください。"); return; }
          if (key === "to" && !v) { // うっかり空にすると本文から消えるので、選んだときだけ受け付ける
            const was = rule; i.value = rule.to; toast("正しい表記が空なので、元に戻しました", [`「${rule.from}」を本文から消す設定にする`, () => { const at = rules.indexOf(was); if (at < 0) return; rule = { ...was, to: "" }; i.value = ""; set(rules.with(at, rule), { draw: false }); row.rule = rule; counts(); }]); return;
          }
          rule = next; tell(""); set(rules.with(at, next), { draw: false }); row.rule = next; counts(); };
        i.onkeydown = e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); i.blur(); } }; return i;
      };
      const hit = el("span", { className: "hit sub" }), del = el("button", { type: "button", className: "quiet icon", title: "削除", attr: { "aria-label": `「${rule.from}」を削除` } }, icon("trash"));
      const row = el("li", {}, field("from", "間違って出る言葉"), icon("arrow"), field("to", "正しい表記"), hit, del); row.rule = rule;
      del.onclick = () => { const at = rules.indexOf(rule), near = row.nextElementSibling || row.previousElementSibling; set(rules.filter(r => r !== rule), { draw: false }); row.remove(); if (!rules.length) list(); (near?.querySelector("button") || $("addfrom")).focus(); toast(`「${rule.from}」を削除しました`, ["元に戻す", () => { if (rules.some(r => keyOf(r.from) === keyOf(rule.from))) tell(`「${rule.from}」はもう一度登録されているので、そのままにしました。`); else set(rules.toSpliced(at, 0, rule)); }]); };
      return row;
    })); counts();
  }
  /** 今の文字起こしに何か所あるか */
  function counts() {
    const r = open() && state.ss.length ? applyRules(state.ss, made) : null; $("dictapply").hidden = !r; if (!r) { for (const e of $("dictlist").children) e.querySelector(".hit").textContent = ""; return; }
    for (const e of $("dictlist").children) { const n = r.hits.get(rules.indexOf(e.rule)) || 0; e.querySelector(".hit").textContent = n ? `${num(n)}か所` : ""; }
    $("dictapply").disabled = !r.count; $("dictapply").textContent = r.count ? `${$("dictfind").value.trim() ? "表示していない言葉も含めて" : ""}${num(r.count)}か所に適用` : "該当なし"; $("dictapply").title = "辞書のすべての言葉を、今の文字起こしに当てます";
  }
  function apply() {
    const r = applyRules(state.ss, made); if (!r.count) return; const mark = change(() => { state.ss = r.ss; }); counts(); toast(`${num(r.count)}か所を置き換えました`, ["元に戻す", () => { change.undoIf(mark); counts(); }]);
  }

  let erase = null; // 空欄のまま 2 度押したときだけ、消す設定として受け付ける
  $("dictadd").onsubmit = e => {
    e.preventDefault(); const from = $("addfrom").value.trim(), to = $("addto").value.trim(); if (!from) { $("addfrom").focus(); return; }
    const rs = splitFrom(from).filter(f => f && f !== to).map(f => ({ from: f, to })); if (!rs.length) { tell("左右で違う言葉を入れてください。"); return; }
    if (!to && erase !== from) { erase = from; tell(`正しい表記が空です。もう一度「追加」を押すと、「${from}」を本文から消す設定になります。`); $("addto").focus(); return; }
    erase = null;
    const r = add(rs); tell(`「${rs.map(x => x.from).join("」「")}」→「${to || "（消す）"}」を${r.added ? "登録しました" : "更新しました"}。`); $("addfrom").value = $("addto").value = ""; $("addfrom").focus();
  };
  $("addfrom").onkeydown = e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && !$("addto").value) { e.preventDefault(); if ($("addfrom").value.trim()) $("addto").focus(); } };
  // 1 件ずつの欄に表を貼ったときは、まとめて登録の確認へ回す
  $("addfrom").onpaste = e => { const t = e.clipboardData.getData("text/plain"); if (!/[\t\n]/.test(t.trim())) return; if (!readTable(t).rules.length) return; e.preventDefault(); restart(); paste(true); $("bulktext").value = t; typed(); $("bulkgo").focus(); $("bulk").scrollIntoView({ block: "nearest" }); };
  /* ---- まとめて登録: 選ぶか貼る → 中身を確かめる → 登録する ---- */
  const paste = on => { $("bulktext").hidden = !on; $("bulkpaste").setAttribute("aria-expanded", on); };
  /** 確かめている内容(src)を読み直して見せる。辞書が変わったときにも呼ぶ */
  function check() {
    $("bulkcheck").hidden = !src; $("bulkpick").hidden = !!src?.file; if (!src) return;
    const got = readTable(src.text, src), now = new Map(rules.map(r => [keyOf(r.from), r])), all = [...new Map(got.rules.map(r => [keyOf(r.from), r])).values()], empty = all.filter(r => !r.to), key = empty.map(r => r.from).join("\n"); if (src.wipe !== key) src.wipe = ""; // 消す言葉が変わったら、許可を取り直す
    const use = all.filter(r => r.to || src.wipe);
    const had = r => now.get(keyOf(r.from)), fresh = use.filter(r => had(r)?.to !== r.to), over = fresh.filter(had).length, twice = got.rules.length - all.length;
    const kind = r => (!r.to && !src.wipe ? "登録しません" : had(r)?.to === r.to ? "登録済み" : had(r) ? `今は「${had(r).to || "消す"}」` : r.to ? "" : "本文から消す"), rank = r => (!r.to ? 0 : had(r) && had(r).to !== r.to ? 1 : 2);
    const order = all.toSorted((a, b) => rank(a) - rank(b)), shown = order.slice(0, src.more ? 2000 : 6); // 消すもの、上書きするものを先に見せる
    src.fresh = fresh; src.bad = got.bad; src.key = key; src.as = got.sep;
    $("bulkinfo").textContent = `${src.name ? `「${src.name}」: ` : ""}${all.length ? `${num(all.length)}件を読み取りました${[over && `${num(over)}件は上書き`, twice && `重複した${num(twice)}行は後の行を使用`].filter(Boolean).map((x, i, xs) => (i ? "、" : "（") + x + (i === xs.length - 1 ? "）" : "")).join("")}` : src.kept ? "登録できなかった行を残しました。直すと登録できます。" : "登録できる行がありません。左の列に間違い、右の列に正しい表記を入れてください。"}`;
    $("bulklist").replaceChildren(...(all.length ? [el("li", { className: "sub cols2" }, el("span", { textContent: "間違って出る言葉" }), el("span"), el("span", { textContent: "正しい表記" }), el("span"))] : []), ...shown.map(r => el("li", { className: kind(r) === "登録しません" ? "off" : "" }, el("span", { textContent: r.from }), icon("arrow"), el("strong", { textContent: r.to || "（空欄）" }), el("span", { className: "sub", textContent: kind(r) }))),
      ...(all.length > shown.length ? [el("li", { className: "sub rest" }, src.more ? `ほか${num(all.length - shown.length)}件` : el("button", { type: "button", className: "link", textContent: `ほか${num(all.length - shown.length)}件を表示`, onclick: () => { src.more = true; check(); $("bulkgo").focus({ preventScroll: true }); } }))] : []));
    $("bulkwipebox").hidden = !empty.length; $("bulkwipe").checked = !!src.wipe; $("bulkwipetext").textContent = `正しい表記が空の${num(empty.length)}件も登録する（本文から消す言葉になります）`;
    $("bulkbad").textContent = got.bad.length ? `登録できない行が${num(got.bad.length)}行あります: ${got.bad.slice(0, 2).map(b => `「${b.trim().slice(0, 20)}」`).join("")}${got.bad.length > 2 ? "など" : ""}${got.cut ? "。引用符（\"）が閉じていないので、そこから後は読んでいません" : ""}` : ""; $("bulkbad").hidden = !got.bad.length;
    $("bulkheadbox").hidden = !got.table; $("bulkhead1").checked = got.head; $("bulkswap").hidden = !all.length && !src.swap;
    $("bulkgo").disabled = !fresh.length; $("bulkgo").textContent = fresh.length ? `${num(fresh.length)}件を登録する` : use.length ? "すべて登録済み" : "登録する";
  }
  const restart = () => { turn++; src = null; $("bulktext").value = ""; paste(false); check(); };
  $("bulkpaste").onclick = () => { const on = $("bulktext").hidden; restart(); paste(on); if (on) $("bulktext").focus(); };
  const typed = () => { turn++; const text = $("bulktext").value; src = text.trim() ? { ...src, text, kept: false, sep: text.includes('"') ? src?.sep : undefined } : null; check(); };
  $("bulktext").oninput = typed;
  $("bulkswap").onclick = () => { src.swap = !src.swap; check(); }; $("bulkhead1").onchange = () => { src.head = $("bulkhead1").checked; check(); }; $("bulkwipe").onchange = () => { src.wipe = $("bulkwipe").checked ? src.key : ""; check(); };
  $("bulkstop").onclick = () => { restart(); $("bulkfile").focus(); }; $("dict").addEventListener("close", e => { if (e.target === $("dict") && !$("dict").open) restart(); }); // すぐ開き直したときに、新しく選んだものまで消さない
  $("bulkgo").onclick = () => {
    if (sync()) return void toast("別のタブで辞書が変わりました。内容を確かめて、もう一度押してください。"); if (!src?.fresh.length) return;
    const { fresh, bad, as } = src; restart(); $("dictfind").value = ""; const r = add(fresh);
    if (bad.length) { const text = bad.join("\n"); paste(true); $("bulktext").value = text; src = { text, kept: true, sep: as }; check(); } // 直してもう一度登録できるように残す
    tell(""); toast(`${num(fresh.length)}件を登録しました${lost ? `。${LOST}` : ""}`, ["元に戻す", () => r.undo()]); $("listhead").scrollIntoView({ block: "nearest" });
  };
  /** 表計算の「Unicode テキスト」は UTF-16、日本語版 Excel の CSV は Shift_JIS */
  function read(b) {
    const h = new Uint8Array(b, 0, Math.min(2, b.byteLength)), utf16 = h[0] === 0xff && h[1] === 0xfe ? "utf-16le" : h[0] === 0xfe && h[1] === 0xff ? "utf-16be" : ""; if (utf16) return new TextDecoder(utf16).decode(b);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return new TextDecoder("shift_jis").decode(b); }
  }
  async function take(f) {
    if (!f) return; restart(); const me = turn, wrong = t => { toast(t); $("bulkfile").focus(); };
    if (/\.(xlsx?|xlsm|numbers|ods)$/i.test(f.name)) return wrong("表計算のファイルは直接読めません。CSVで保存し直すか、2列をコピーして「表を貼り付ける」を使ってください。");
    if (f.size > 5e6) return wrong("ファイルが大きすぎます。5 MBまでのCSVを選んでください。");
    let t; try { t = read(await f.arrayBuffer()); } catch { if (me === turn) wrong("ファイルを読めませんでした。"); return; } if (me !== turn) return; // 読む間に閉じたか、別のものを選んだ
    if (t.includes("\0")) return wrong("CSVとして読めませんでした。");
    src = { text: t, name: f.name, file: true, csv: true }; check(); $("bulkgo").disabled ? $("bulkstop").focus() : $("bulkgo").focus(); $("bulk").scrollIntoView({ block: "nearest" });
  }
  $("bulkfile").onchange = () => { const f = $("bulkfile").files[0]; $("bulkfile").value = ""; take(f); };
  const dragged = e => [...(e.dataTransfer?.types || [])].includes("Files"), box = $("dict"); // 画面全体のドロップ(音声の受け取り)には渡さない
  box.addEventListener("dragover", e => { if (!dragged(e)) return; e.preventDefault(); e.stopPropagation(); box.classList.add("over"); });
  box.addEventListener("dragleave", e => { if (!box.contains(e.relatedTarget)) box.classList.remove("over"); });
  box.addEventListener("drop", e => { if (!dragged(e)) return; e.preventDefault(); e.stopPropagation(); box.classList.remove("over"); take(e.dataTransfer.files[0]); });
  $("bulkform").onclick = () => download(toCsv([{ from: "リアクト", to: "React" }, { from: "山田太朗", to: "山田太郎" }]), "置き換え辞書のひな形.csv");
  $("dictfind").oninput = list; $("dictcsv").onclick = () => download(toCsv(rules), "置き換え辞書.csv"); $("dictapply").onclick = apply;
  const show = () => { editor.finish(); $("dictfind").value = ""; tell(""); restart(); list(); $("dict").showModal(); $("dict").scrollTop = 0; };
  $("opendict").onclick = () => { show(); if (matchMedia("(hover: hover)").matches) $("addfrom").focus({ preventScroll: true }); };
  $("startdict").onclick = () => { show(); $("bulkfile").focus({ preventScroll: true }); };
  addEventListener("storage", e => { if (e.key === KEY) sync(); });

  /* ---- その場で置き換える ---- */
  const one = () => { const from = $("fixfrom").value.trim(); return from ? compile([{ from, to: $("fixto").value.trim() }]) : null; };
  let spot = null, at = null, origin = null; // origin: 閉じたあとフォーカスを戻す文(なければ上の「置き換え」)。 spot: 本文で選んだ所 { i, start, end, text }。「この箇所だけ」に使う
  $("fixkeep").checked = store.get("fixkeep") === "1";
  function preview() {
    const c = one(), from = $("fixfrom").value.trim(), to = $("fixto").value.trim(), keep = $("fixkeep").checked, found = []; let count = 0;
    if (c) for (const s of state.ss) for (const m of matches(s.text, c)) { count++; if (found.length < 4) found.push([s, m]); }
    editor.mark(c && (t => matches(t, c)));
    $("fixinfo").textContent = !c ? "本文の言葉を選んでから開くと、ここに入ります。" : count ? `${num(count)}か所見つかりました。` : "この文字起こしには見つかりませんでした。";
    $("fixlist").replaceChildren(...found.map(([s, m]) => el("li", {}, el("span", { className: "time", textContent: clock(s.start) }), el("span", {}, (m.start > 10 ? "…" : "") + s.text.slice(Math.max(0, m.start - 10), m.start), el("mark", { textContent: s.text.slice(m.start, m.end) }), s.text.slice(m.end, m.end + 14) + (s.text.length > m.end + 14 ? "…" : "")))), ...(count > found.length ? [el("li", { className: "sub", textContent: `ほか${num(count - found.length)}か所` })] : []));
    $("fixgo").disabled = !c || !to || from === to || (!count && !keep);
    $("fixgo").textContent = count ? `${num(count)}か所${count > 1 ? "すべて" : "を"}置き換える` : keep ? "辞書に登録する" : "置き換える";
    $("fixwipe").hidden = !count || !!to; $("fixwipe").textContent = `${num(count)}か所から消す`;
    $("fixone").hidden = !(spot && count > 1 && to && from !== to && from === spot.text);
    if ($("fix").matches(":popover-open")) place($("fix"), at);
  }
  function openFix(text = "", rect = $("openfix").getBoundingClientRect(), p = null) {
    spot = null; if (p?.text && p.a === p.b) { const t = state.ss[p.a].text, start = p.from + (t.slice(p.from).length - t.slice(p.from).trimStart().length); if (t.startsWith(p.text, start)) spot = { i: p.a, start, end: start + p.text.length, text: p.text }; }
    at = rect; origin = p ? p.a : null; $("fixfrom").value = text; $("fixto").value = ""; $("fix").showPopover(); preview(); $(text ? "fixto" : "fixfrom").focus({ preventScroll: true });
  }
  $("fixfrom").oninput = $("fixto").oninput = preview; $("fixkeep").onchange = () => { store.set("fixkeep", $("fixkeep").checked ? "1" : "0"); preview(); }; $("fixclose").onclick = () => $("fix").hidePopover();
  $("fix").addEventListener("toggle", e => { if (e.newState !== "closed") return; editor.mark(null); if ([document.body, $("result")].includes(document.activeElement) || $("fix").contains(document.activeElement)) origin === null ? $("openfix").focus() : editor.focus(origin); });
  $("fixwipe").onclick = () => { const from = $("fixfrom").value.trim(); $("fix").hidePopover(); replace({ from, to: "" }, false); };
  $("fix").onsubmit = e => { e.preventDefault(); if ($("fixgo").disabled) return; const from = $("fixfrom").value.trim(), to = $("fixto").value.trim(); $("fix").hidePopover(); replace({ from, to }, $("fixkeep").checked); };
  $("fixone").onclick = () => {
    const { i, start, end, text } = spot || {}, s = state.ss[i]; if (!s || s.text.slice(start, end) !== text) return $("fix").hidePopover(); const from = $("fixfrom").value.trim(), to = $("fixto").value.trim(), also = $("fixkeep").checked ? add([{ from, to }]).undo : null; $("fix").hidePopover();
    const mark = change(() => { state.ss = state.ss.with(i, retime(s, s.text.slice(0, start) + to + s.text.slice(end))); }, { also });
    toast(`1か所を「${to}」に置き換えました${also ? kept_() : ""}`, ["元に戻す", () => change.undoIf(mark)]);
  };
  $("fix").addEventListener("keydown", e => { // Tab は小窓の中を回る
    if (e.key !== "Tab") return; const all = [...$("fix").querySelectorAll("input, button")].filter(x => !x.disabled && !x.hidden), a = all[0], z = all.at(-1); if (document.activeElement === (e.shiftKey ? a : z)) { e.preventDefault(); (e.shiftKey ? z : a).focus(); }
  });
  $("fix").addEventListener("keydown", e => { if (e.key === "Enter" && e.target === $("fixfrom") && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); $("fixto").focus(); } });
  let kept = null; $("openfix").onpointerdown = () => (kept = editor.picked());
  $("openfix").onclick = () => { const p = kept || editor.picked(); kept = null; editor.finish(); editor.hideSel(); openFix(p?.text && p.text.length <= 40 ? p.text : "", undefined, p); };

  /** 1 つの言葉を今の文字起こし全体で置き換える */
  function replace(rule, keep) {
    const r = applyRules(state.ss, compile([rule])), also = keep ? add([rule]).undo : null, mark = r.count ? change(() => { state.ss = r.ss; }, { also }) : null;
    toast(r.count ? `${num(r.count)}か所${rule.to ? `を「${rule.to}」に置き換えました` : `から「${rule.from}」を消しました`}${keep ? kept_() : ""}` : `「${rule.from}」を辞書に登録しました${lost ? kept_() : ""}`, ["元に戻す", () => (mark ? change.undoIf(mark) : also?.())]);
  }

  // 画面の回転や、画面上のキーボードで大きさが変わったとき
  for (const t of [window, window.visualViewport]) t?.addEventListener("resize", () => { if ($("fix").matches(":popover-open")) place($("fix"), origin === null ? $("openfix").getBoundingClientRect() : at); });

  badge();
  return {
    openFix, close: () => { spot = null; $("fix").hidePopover(); }, refresh: () => $("dict").open && counts(), get compiled() { return made; }, apply: ss => applyRules(ss, made).ss,
    /** 手で直した言葉がほかにもあれば、まとめて直すことを提案する */
    offer(rule) {
      if (!rule || rules.some(r => r.from === rule.from && r.to === rule.to)) return; const c = compile([rule]), n = state.ss.reduce((k, s) => k + matches(s.text, c).length, 0);
      if (n) toast(`「${rule.from}」はほかに${num(n)}か所あります`, [`すべて「${rule.to}」に直す`, () => replace(rule, true)]); else toast(`「${rule.from}」→「${rule.to}」に直しました`, ["辞書に登録", () => { add([rule]); toast(lost ? LOST : "登録しました。次回から自動で直します。"); }]);
    },
  };
}
