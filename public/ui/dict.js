// 置き換え辞書の画面と、その場での置き換え
import { $, ask, el, icon, num, quiet, store, toast } from "./dom.js";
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
  let lost = false; const LOST = "この端末に辞書を保存できませんでした。CSVで保存してください。";

  let last = store.get(KEY), base = rules; // 最後に読み書きした文字と、そのときの中身
  function save() { const s = JSON.stringify(rules); lost = !store.set(KEY, s); if (!lost) { last = s; base = rules; store.remove(OLD); } }
  function set(next, { draw = true } = {}) {
    rules = next; made = compile(rules); save(); if (lost) tell("");
    badge(); if (draw && $("dict").open) list(); else refresh(); if (src) check();
  }
  const badge = () => { $("dict").classList.toggle("some", rules.length > 0); $("dictcount").textContent = num(rules.length); $("dictcount").hidden = !rules.length; $("listhead").textContent = `登録した言葉${rules.length ? `（${num(rules.length)}件）` : ""}`; };
  /** 別のタブで変わっていれば取り込む。変わっていたら true */
  function sync() {
    const now = store.get(KEY); if (now === last) return false; const theirs = load(); last = now;
    if (lost) { // 保存できていない変更は、相手の内容に重ねる
      const index = rs => new Map(rs.map(r => [keyOf(r.from), r])), was = index(base), mine = index(rules), out = index(theirs); base = theirs;
      for (const [k, r] of was) if (!mine.has(k) && out.get(k)?.to === r.to) out.delete(k);
      for (const [k, r] of mine) if (was.get(k)?.to !== r.to || was.get(k).from !== r.from) out.set(k, r);
      rules = [...out.values()]; save();
    } else rules = base = theirs;
    made = compile(rules); badge(); if ($("dict").open) list(); else refresh(); if (src) check(); return true;
  }
  /** 登録する。undo は、いま登録した分だけを元に戻す(そのあとに変えたものは残す) */
  const add = rs => {
    const old = new Map(rules.map(r => [keyOf(r.from), r])), mine = new Map(rs.map(r => [keyOf(r.from), r])), r = mergeRules(rules, rs); set(r.rules);
    r.undo = () => { sync(); set(rules.flatMap(x => { const k = keyOf(x.from), m = mine.get(k); if (!m || m.from !== x.from || m.to !== x.to) return [x]; const o = old.get(k); return o ? [o] : []; })); };
    return r;
  };

  /* ---- 辞書の画面 ---- */
  function list() {
    if (rules.length < 10) $("dictfind").value = "";
    const q = $("dictfind").value.trim().toLowerCase(), shown = rules.filter(r => !q || r.from.toLowerCase().includes(q) || r.to.toLowerCase().includes(q));
    $("dictfind").hidden = rules.length < 10; $("dictempty").hidden = rules.length > 0; $("dictcsv").hidden = !rules.length;
    $("dictlist").replaceChildren(...shown.map(rule => {
      const field = (key, label) => {
        const i = el("input", { value: rule[key], spellcheck: false, attr: { "aria-label": label } });
        i.onchange = () => { const v = i.value.trim(), next = { ...rule, [key]: v }, at = rules.indexOf(rule); if (at < 0) return;
          if (!next.from || next.from === next.to || rules.some((r, k) => k !== at && keyOf(r.from) === keyOf(next.from))) { i.value = rule[key]; tell(next.from && next.from !== next.to ? `「${next.from}」はすでに登録されています。` : "左右で違う言葉を入れてください。"); return; }
          if (key === "to" && !v) { // うっかり空にすると本文から消えるので、選んだときだけ受け付ける
            const was = rule; i.value = rule.to; toast("正しい表記が空なので、元に戻しました", [`「${rule.from}」を本文から消す設定にする`, () => { const at = rules.indexOf(was); if (at < 0) return; row.rule = rule = { ...was, to: "" }; i.value = ""; set(rules.with(at, rule), { draw: false }); }]); return;
          }
          row.rule = rule = next; tell(""); set(rules.with(at, next), { draw: false }); };
        i.onkeydown = e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); i.blur(); } }; return i;
      };
      const hit = el("span", { className: "hit sub" }), del = el("button", { type: "button", className: "quiet icon", title: "削除", attr: { "aria-label": `「${rule.from}」を削除` } }, icon("trash"));
      const row = el("li", {}, field("from", "間違って出る言葉"), icon("arrow"), field("to", "正しい表記"), hit, del); row.rule = rule;
      del.onclick = () => { const at = rules.indexOf(rule), near = row.nextElementSibling || row.previousElementSibling; set(rules.filter(r => r !== rule), { draw: false }); row.remove(); if (!rules.length || rules.length === 9) list(); (near?.querySelector("button") || $("addfrom")).focus(); toast(`「${rule.from}」を削除しました`, ["元に戻す", () => { if (rules.some(r => keyOf(r.from) === keyOf(rule.from))) tell(`「${rule.from}」はもう一度登録されているので、そのままにしました。`); else set(rules.toSpliced(at, 0, rule)); }]); };
      return row;
    })); refresh();
  }
  /* ---- この本文を辞書で直す ---- */
  const panel = $("corrections"), review = $("review"), correct = $("correct");
  let preview, pressed;
  function refresh() {
    if (!panel.hidden && open()) previewChanges();
    if (!$("dict").open) return;
    const ready = open() && !!state.ss.length;
    $("dictapply").hidden = $("dicthelp").hidden = !ready;
    const hits = ready && (preview || applyRules(state.ss, made)).hits;
    for (const e of $("dictlist").children) {
      const n = hits && hits.get(rules.indexOf(e.rule));
      e.querySelector(".hit").textContent = n ? `${num(n)}か所` : "";
    }
  }
  function previewChanges() {
    // 照合は全語まとめて1回。元の位置で色を付け、確認した結果をそのまま使う。
    const changed = preview && (preview.source !== state.ss || preview.made !== made);
    if (!preview || changed) {
      const ranges = [], result = applyRules(state.ss, made, ranges);
      preview = { source: state.ss, made, ranges, ...result };
      let removed = 0;
      $("changes").replaceChildren(...[...result.hits].map(([k, n]) => {
        const { from, to } = rules[k];
        if (!to) removed += n;
        return el("li", {}, el("span", { textContent: from }), icon("arrow"),
          el("strong", { textContent: to || "本文から消す", className: to ? "" : "remove" }),
          el("span", { className: "sub", textContent: `${num(n)}か所` }));
      }));
      $("changes").scrollTop = 0;
      correct.hidden = $("changes").hidden = !result.count;
      correct.textContent = `${num(result.count)}か所を直す`;
      const message = result.count ? `この本文にある${num(result.hits.size)}語${removed ? `（うち${num(removed)}か所を消します）` : ""}`
        : rules.length ? "この本文に、辞書で直せる言葉はありません。" : "辞書は空です。「辞書を開く」から言葉を登録できます。";
      $("summary").textContent = (changed ? "内容が変わりました。もう一度確認してください。" : "") + message;
    }
    editor.highlight("search", preview.ranges);
  }
  function close() {
    if (panel.hidden) return;
    panel.hidden = true; review.setAttribute("aria-expanded", "false"); preview = pressed = null;
    editor.highlight("search", []); editor.fit();
  }
  function inspect() {
    editor.finish(); editor.hideSel(); editor.closeSearch(); quiet(); sync();
    panel.hidden = false; review.setAttribute("aria-expanded", "true"); refresh(); editor.fit();
    $("reviewhead").focus({ preventScroll: true });
    if (preview.count) editor.revealHit(preview.ranges[0]);
  }
  review.onclick = inspect;
  $("closereview").onclick = () => { close(); review.focus({ preventScroll: true }); };
  addEventListener("keydown", e => {
    if (!panel.hidden && open() && e.key === "Escape" && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && !document.querySelector("dialog[open]")) {
      e.preventDefault(); $("closereview").click();
    }
  });
  correct.onpointerdown = () => { pressed = preview; };
  correct.onclick = e => {
    const seen = e.detail && pressed ? pressed : preview; pressed = null;
    editor.finish();
    if (sync() || seen !== preview || preview.source !== state.ss || preview.made !== made) return refresh();
    const { ss, count } = preview;
    $("closereview").click();
    const mark = change(() => { state.ss = ss; });
    toast(`辞書で${num(count)}か所を直しました`, ["元に戻す", () => change.undoIf(mark)]);
  };
  $("dictapply").onclick = () => { $("dict").close(); inspect(); };

  /** 同じ言葉が別の表記で登録されていたら、今の内容を見せてから変更する。 */
  const registered = r => rules.find(x => keyOf(x.from) === keyOf(r.from));
  function register(rs, done, confirmed) {
    sync();
    const fresh = rs.filter(r => registered(r)?.to !== r.to);
    if (!fresh.length) return toast("同じ内容がすでに登録されています。");
    const over = fresh.filter(registered);
    if (over.length && confirmed !== rules) {
      const detail = over.map(r => `「${r.from}」の登録を「${registered(r).to || "本文から消す"}」から「${r.to || "本文から消す"}」に変更します。`).join("\n");
      const before = rules;
      return ask("登録済みの表記を変更しますか？", detail, "変更する", () => register(rs, done, before));
    }
    done(add(fresh));
  }
  let erase = null; // 空欄のまま 2 度押したときだけ、消す設定として受け付ける
  $("dictadd").onsubmit = e => {
    e.preventDefault(); const from = $("addfrom").value.trim(), to = $("addto").value.trim(); if (!from) { $("addfrom").focus(); return; }
    const rs = splitFrom(from).filter(f => f && f !== to).map(f => ({ from: f, to })); if (!rs.length) { tell("左右で違う言葉を入れてください。"); return; }
    if (!to && erase !== from) { erase = from; tell(`正しい表記が空です。もう一度「追加」を押すと、「${from}」を本文から消す設定になります。`); $("addto").focus(); return; }
    erase = null;
    register(rs, r => {
      tell(`「${rs.map(x => x.from).join("」「")}」→「${to || "（消す）"}」を${r.added ? "登録しました" : "更新しました"}。`); $("addfrom").value = $("addto").value = ""; $("addfrom").focus();
    });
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
  $("dictfind").oninput = list; $("dictcsv").onclick = () => download(toCsv(rules), "置き換え辞書.csv");
  const show = () => { editor.finish(); quiet(); sync(); $("dictfind").value = ""; tell(""); restart(); $("dict").showModal(); list(); $("dict").scrollTop = 0; };
  $("manage").onclick = $("opendict").onclick = () => { show(); if (matchMedia("(hover: hover)").matches) $("addfrom").focus({ preventScroll: true }); };
  $("startdict").onclick = () => { show(); $("bulkfile").focus({ preventScroll: true }); };
  addEventListener("storage", e => { if (e.key === KEY || e.key === null) sync(); });

  /** 今の一致だけ、または文字起こし全体を置き換える */
  function replace(rule, hit) {
    let r;
    if (hit) {
      const { i, start, end } = hit, s = state.ss[i];
      r = { count: 1, ss: state.ss.with(i, retime(s, s.text.slice(0, start) + rule.to + s.text.slice(end))) };
    } else r = applyRules(state.ss, compile([rule]));
    const mark = change(() => { state.ss = r.ss; });
    const text = rule.to ? `を「${rule.to}」に直しました` : `から「${rule.from}」を消しました`;
    toast(`${num(r.count)}か所${text}`, ["元に戻す", () => change.undoIf(mark)], ...proposal(rule));
  }

  function proposal(rule) {
    if (!rule.to || registered(rule)?.to === rule.to) return [];
    return [["辞書に登録", () => register([rule], r => {
      const mark = change.dictionary(r.undo);
      toast(`「${rule.from}」→「${rule.to}」を辞書に登録しました${lost ? `。${LOST}` : ""}`, ["元に戻す", () => change.undoIf(mark)]);
    }), "次回から自動で直す"]];
  }

  badge();
  return {
    replace, refresh, close, apply: ss => applyRules(ss, made).ss,
    offer(rule) {
      if (!rule) return;
      const c = compile([rule]), n = state.ss.reduce((k, s) => k + matches(s.text, c).length, 0);
      const actions = proposal(rule);
      if (n) toast(`「${rule.from}」はほかに${num(n)}か所あります`, ["ほかも確認", () => editor.suggest(rule)], ...actions);
      else if (actions.length) toast(`「${rule.from}」→「${rule.to}」に直しました`, ...actions);
    },
  };
}
