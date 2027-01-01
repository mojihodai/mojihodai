// 画面全体の流れ: ファイルを選ぶ → 文字起こし → 話者分け → 直して書き出す
import { audioKey, decode, durationMatch, RATE, recordingMatch, similarRecording } from "./lib/audio.js";
import { Asr } from "./lib/asr.js";
import { Diarizer } from "./lib/diarize.js";
import { hasModel, modelSize, prefetch } from "./lib/models.js";
import { appendWords, resumeSpeakers, sentences } from "./lib/transcript.js";
import { suggest } from "./lib/dict.js";
import { mergeSpeakers, talk } from "./lib/edit.js";
import { createHistory } from "./lib/history.js";
import { clock } from "./lib/export.js";
import { $, el, icon, num, quiet as hush, span, store, toast } from "./ui/dom.js";
import { createEditor } from "./ui/editor.js";
import { createPlayer, peaksOf } from "./ui/player.js";
import { setupIntro } from "./ui/intro.js";
import { createDict } from "./ui/dict.js";
import { createExport, save } from "./ui/export.js";

if (!globalThis.DecompressionStream || !globalThis.WebAssembly || !globalThis.Worker || !globalThis.ResizeObserver ||
    !Array.prototype.with || !Array.prototype.toSpliced || !Array.prototype.toSorted || !Array.prototype.at ||
    !$("toasts").showPopover || !$("toasts").hidePopover || !$("export").showModal || !$("export").close || !("inert" in HTMLElement.prototype)) {
  throw Object.assign(new Error("未対応のブラウザです"), { unsupported: true });
}

const TITLE = document.title;
const ASR = ["asr", "vad"], DIAR = ["diar", "diarGraph", "ort"]; // ダウンロードするデータ

const asr = new Asr(), diar = new Diarizer(), history = createHistory();
/** 開いている文字起こし。ss と names は書き換えず、必ず新しい配列に差し替える(元に戻すため) */
const state = { id: null, title: "", duration: 0, created: 0, ss: [], names: [], peaks: null, audioKey: null, max: 0, resume: null, skipped: null }; // max: 話者の最大人数(0 は自動)
let file = null, attached = null, busy = false, job = 0, pending = null; // pending: 認識中の本文と再開位置
const name = k => (k < 0 || k === undefined ? "" : state.names[k] || `話者${k + 1}`);
/** 画面を切り替える。前の文字起こしに対して開いていた画面は、別の文字起こしに効かないように閉じる */
const view = v => { hush(); editor.hideSel(); if (document.body.dataset.view !== "work") for (const d of document.querySelectorAll("dialog[open]")) d.close(); document.body.dataset.view = v; }; // 待つ間に開いた辞書は、入力の途中かもしれないので閉じない
let visit = 0; // 開く・戻る・始めるのたびに進める。待っている間に別の操作が始まったら、古い方は何もしない

/* ---- 変更と取り消し ---- */
const past = [], snap = () => ({ ss: state.ss, names: state.names, title: state.title, max: state.max, resume: state.resume });
/** 辞書だけの変更は本文を保存せず、取り消しの処理だけを積む。 */
function remember(mark) {
  past.push(mark); if (past.length > 100) past.shift(); $("undo").disabled = false; return mark;
}
/** fn の中で state を変える。quiet は本文を作り直さない。戻り値は undoIf に渡す目印。 */
function change(fn, { quiet = false } = {}) {
  hush(); const before = snap(); fn(); if (before.ss === state.ss && before.names === state.names && before.title === state.title) return null;
  if (state.resume) {
    if (before.title !== state.title) state.resume = { ...state.resume, autoTitle: false };
    if (before.ss !== state.ss || before.names !== state.names) fixPrefix();
  }
  remember(before); keep(); if (!quiet) editor.render(); people(); facts(); return before;
}
/** 入力の途中のもの(文、題名、話者名)を確定する */
function settle() { editor.finish(); const e = document.activeElement; if (e === $("title") || e?.dataset?.speaker) e.onchange?.(); }
change.dictionary = undo => remember({ undo });
change.undo = () => {
  settle(); hush(); const b = past.pop(); if (!b) return;
  $("undo").disabled = !past.length;
  if (b.undo) return b.undo();
  const { speakerAt, ...was } = b; Object.assign(state, was); $("title").value = state.title; $("recount").value = String(state.max); keep(); editor.render(speakerAt); people(); facts();
};
/** 知らせの「元に戻す」用。そのあとに別の変更があれば戻さない */
change.undoIf = mark => { settle(); if (past.at(-1) === mark) change.undo(); else toast("そのあとに変更があります。上の「元に戻す」で順に戻せます。"); };
function forgetUndo() { past.length = 0; $("undo").disabled = true; }
function reset() { editor.closeSearch(); attached = pending = null; $("unsaved").hidden = true; forgetUndo(); }

/* ---- 自動保存 ---- */
let timer = null, unsaved = false, version = 0, trimmed = null, writing = Promise.resolve();
const keep = () => { unsaved = true; version++; clearTimeout(timer); timer = setTimeout(flush, 300); };
/** 保存が終わるまで待つ。失敗していれば unsaved が true のまま残る */
function flush() { clearTimeout(timer); return (writing = writing.then(write)); }
async function write() {
  if (!unsaved || !state.id) return; const v = version, { id } = state;
  try {
    if (state.ss.length || state.resume) await history.put(pack()); else await history.remove(id);
    if (trimmed !== id) { trimmed = id; trim().catch(e => console.warn(e)); } // 新しく増えた分だけ古いものを片付ける
    if (v === version) { unsaved = false; $("unsaved").hidden = true; store.remove(RESCUE + id); }
  } catch (e) { console.warn("保存できませんでした:", e); if (state.id === id) $("unsaved").hidden = false; }
  if (busy && state.resume && stage.name === "asr") saveNote();
}
const newId = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
function pack() {
  const { id, title, duration, created, ss, names, peaks, max, audioKey, resume, skipped } = state;
  return { id, title, duration, created, updated: Date.now(), ss, names, peaks, max, audioKey, ...(resume ? { resume } : {}), ...(skipped ? { skipped } : {}) };
}

/**
 * 1 つの文字起こしは 1 つのタブだけで開く(別々に直して片方が消えるのを防ぐ)。
 * 使っている間はロックを持ち続け、タブを閉じるとブラウザが自動で放す。取れなければ null。
 */
const hold = (id, wait) => new Promise((got, reject) => {
  if (!navigator.locks) return got(() => {});
  navigator.locks.request(`mojiokoshin:${id}`, wait ? { signal: AbortSignal.timeout(wait) } : { ifAvailable: true }, lock => (lock ? new Promise(free => got(free)) : got(null))).catch(reject);
}).catch(e => e.name === "SecurityError" ? () => {} : null);
let free = null; const own = next => { free?.(); free = next; };

// ページを閉じるときは保存の完了を待てないので、すぐ書ける localStorage に退避し、次に開いたとき履歴へ移す
const RESCUE = "rescue:";
function rescue() {
  settle(); checkpoint(); if (!unsaved || !state.id || (!state.ss.length && !state.resume)) return !unsaved;
  const peaks = state.resume && state.peaks ? Array.from(state.peaks) : null;
  return store.set(RESCUE + state.id, JSON.stringify({ ...pack(), peaks }, state.resume ? null : (k, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v)));
}
/** 履歴から最新の内容を取り出す。閉じる直前の退避があれば、先に履歴へ移す。必ずロックを取ってから呼ぶ */
async function latest(id) {
  const key = RESCUE + id, old = await history.get(id); let r = null; try { r = JSON.parse(store.get(key)); } catch {}
  if (r && !(old?.updated >= r.updated)) { r.peaks = r.peaks ? Uint8Array.from(r.peaks) : old?.peaks || null; await history.put(r); store.remove(key); return r; }
  store.remove(key); return old;
}
const rescued = () => { try { return Object.keys(localStorage).filter(k => k.startsWith(RESCUE)).map(k => k.slice(RESCUE.length)); } catch { return []; } };
/** ロックを取れたときだけ fn を行う。取れなければ(別のタブで開いていれば) false */
async function using(id, fn, wait) { const mine = await hold(id, wait); if (!mine) return false; try { await fn(); return true; } finally { mine(); } }
const restore = () => Promise.all(rescued().map(id => using(id, () => latest(id), 1500).catch(e => console.warn("退避した変更を戻せません:", e))));

/** 画面を移る前の保存。待つ間に直した分が消えないように、本文を触れなくする。移ってよければ true */
async function leave(ask) {
  const me = ++visit; settle(); $("result").inert = true;
  try { await flush(); } finally { $("result").inert = false; }
  return me === visit && !busy && (!unsaved || (!state.ss.length && !state.resume) || confirm(ask));
}

/* ---- 部品 ---- */
const player = createPlayer({ onTime: (t, on) => editor.now(t, on), onClock: () => editor.reveal(), onMove: () => editor.resume(), onFail: () => { if (busy) { dock(false); return; } settle(); editor.render(); if (attached && !attached.approved) checkLength(NaN); else people(); } });
const editor = createEditor({ state, name, change, player, dictionary: () => dict, learn: (a, b) => dict.offer(suggest(a, b)) });
const dict = createDict({ state, change, editor, download: (text, f) => save(text, f, "text/csv") });
const people_ = () => [...new Set(state.ss.map(s => s.speaker))].filter(k => k >= 0).sort((a, b) => a - b).map(name);
const output = createExport({ state, name, people: people_, editor });

/** 再生バーを出す。文字起こしの間も、待ちながら聞ける */
// 読み進めても、進み具合とその下の書き出しは画面の上に残す
new ResizeObserver(() => $("work").style.setProperty("--lift", `${$("work").getBoundingClientRect().top - $("bar").getBoundingClientRect().top + 10}px`)).observe($("work"));
const dock = on => { $("dock").hidden = !on; $("waitplay").hidden = !on; };

/* ---- 結果の画面 ---- */
function facts() {
  const n = state.ss.reduce((k, s) => k + s.text.length, 0), m = new Set(state.ss.map(s => s.speaker).filter(k => k >= 0)).size;
  $("facts").textContent = [span(state.duration), `${num(n)}文字`, m && `話者${m}人`].filter(Boolean).join("・"); $("howmany").textContent = m ? `${m}人` : "";
  player.show(state); // 波形の色
}
/** 右の列: 話者の名前と、分け直し */
function people() {
  const sec = talk(state.ss, state.names.length), sum = sec.reduce((a, b) => a + b, 0) || 1;
  // 入力の途中でフォーカスを失わないように、人数が変わったときだけ作り直す
  if ($("names").children.length !== state.names.length) $("names").replaceChildren(...state.names.map((_, k) => {
    const i = el("input", { placeholder: `話者${k + 1}`, maxLength: 30, autocomplete: "off", spellcheck: false, data: { speaker: k }, attr: { "aria-label": `話者${k + 1}の名前` } });
    i.onchange = () => rename(k, i.value.trim()); i.onkeydown = e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); const n = $("names").querySelectorAll("input")[k + 1]; (n || $("recount")).focus(); } };
    const hear = el("button", { type: "button", className: "quiet icon", title: "声を聞く", onclick: () => player.sample(k) }, icon("play"));
    return el("li", { className: `k${k % 8}` }, hear, i, el("span", { className: "sub" }));
  }));
  [...$("names").children].forEach((li, k) => {
    const [hear, i, note] = li.children; hear.disabled = !player.ready || !sec[k]; hear.setAttribute("aria-label", `${name(k)}の声を聞く`); if (i.value.trim() !== state.names[k]) i.value = state.names[k];
    note.textContent = sec[k] ? `${clock(sec[k])}（${Math.round((sec[k] / sum) * 100)}%）` : "発言なし";
  });
  $("redo").hidden = !!state.resume && !file;
  $("side").hidden = $("redo").hidden && !state.names.length;
  const can = canSplit(); $("resplit").disabled = !can; $("recount").disabled = !can; $("resplit").textContent = state.names.length ? "分け直す" : "話者を分ける"; $("resplit").classList.toggle("main", can && !state.names.length && !state.resume);
  if (!can) $("redohelp").textContent = attached ? "分け直すには、画面下の音声の案内を確認してください。" : "話者を分けるには、下の「音声を選ぶ」から元のファイルを開いてください。";
  else $("redohelp").textContent = state.names.length ? "人数が違うときは、最大人数を選んで分け直せます。" : "話した人ごとに発言を分けます。";
  if (can && !state.names.length) modelSize(DIAR).then(n => { if (n && !state.names.length && !$("resplit").disabled) $("redohelp").textContent = `話した人ごとに発言を分けます。初回は約${mb(n)} MBをダウンロードします。`; }).catch(() => {});
}
function rename(k, n) {
  if (n === state.names[k]) return; const same = n ? state.names.findIndex((x, j) => j !== k && x === n) : -1;
  change(() => { state.names = state.names.with(k, n); });
  if (same >= 0) toast(`「${n}」が2人います`, ["同じ人としてまとめる", () => change(() => { const r = mergeSpeakers(state.ss, state.names, Math.min(same, k), Math.max(same, k)); state.ss = r.ss; state.names = r.names; })]);
}
function show() { if (!state.names.length && file) $("side").open = !state.resume || !narrow.matches; // 狭い画面でも「話者を分ける」を見せる
  $("continuation").hidden = !state.resume;
  $("openexport").classList.toggle("main", !state.resume);
  if (state.resume) $("resumehelp").textContent = `${clock(state.resume.offset / RATE)}まで文字にしました。${file ? "" : "音声は保存していないので、同じ録音を選んでください。"}`;
  $("title").value = state.title; $("recount").value = String(state.max); dock(!state.resume || !!file); view("result"); editor.render(); people(); facts(); }

$("title").onchange = () => { const t = $("title").value.trim(); if (!t) { $("title").value = state.title; return; } change(() => { state.title = t; }, { quiet: true }); };
$("title").onkeydown = e => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) $("title").blur(); };
$("undo").onpointerdown = e => e.preventDefault(); $("undo").onclick = () => change.undo();

/* ---- 処理の進み具合 ---- */
const stage = { at: 0, name: "" };
function step(n) {
  $("nextstep").hidden = n !== "asr" || $("steps").lastElementChild.hidden;
  $("cancelnote").hidden = true;
  stage.name = n; stage.at = performance.now(); let past = true; for (const li of $("steps").children) { const me = li.dataset.step === n; if (me) past = false; li.className = me ? "on" : past ? "done" : ""; me ? li.setAttribute("aria-current", "step") : li.removeAttribute("aria-current"); } }
function status(text, done = null, measure = false, from = 0) {
  $("status").textContent = text; if (done === null) $("bar").removeAttribute("value"); else $("bar").value = done;
  const spent = (performance.now() - stage.at) / 1000; $("left").textContent = measure && done - from > 0.04 && spent > 4 ? `あと約${span(Math.max(1, Math.ceil(((spent / (done - from)) * (1 - done)) / 5) * 5))}` : "";
  document.title = done !== null && measure ? `${Math.floor(done * 100)}% ${stage.name === "diar" ? "話者分け" : "文字起こし"} | もじほうだい` : TITLE;
}
const say = text => ($("say").textContent = text);
const pct = d => `${Math.floor(d * 100)}%`, mb = n => (n / 1e6).toFixed(0), loading = (what, put) => (a, b) => put(`${what}をダウンロードしています ${mb(a)}${b ? ` / ${mb(b)}` : ""} MB`, b ? a / b : null);
function setBusy(b) {
  busy = b; document.body.classList.toggle("busy", b); for (const id of ["home", "file", "attach", "resume", "resplit", "recount", "title", "undo", "opensearch", "review", "copy", "openexport"]) $(id).disabled = b;
  $("body").inert = b && state.ss.length > 0; // 分け直しの間に直した内容が消えないように
  if (!b) { $("cancelnote").hidden = $("nextstep").hidden = true; output.finish(); $("undo").disabled = !past.length; document.title = TITLE; } b ? awake() : lock?.release().catch(() => {});
}
// 処理の間は画面を消さない(スリープすると止まるため)
let lock = null; async function awake() { try { lock = await navigator.wakeLock?.request("screen"); if (!busy) lock?.release(); } catch { lock = null; } }
document.addEventListener("visibilitychange", () => { if (busy && !document.hidden) awake(); });

/** 失敗の知らせ。最初の画面では選ぶボタンのすぐ下、ほかでは本文の上に出す */
function fail(text) { document.body.dataset.view === "start" ? $("panel").after($("error")) : $("result").before($("error")); $("errortext").textContent = text; $("error").hidden = false; $("error").scrollIntoView({ block: "nearest" }); }
function warnSkipped(skipped) {
  if (skipped?.length) fail(`聞き取れなかった所があります: ${skipped.map(([a, b]) => `${clock(a)}〜${clock(b)}`).join("、")}`);
}
const reason = e => (e instanceof TypeError && /fetch|load failed|network/i.test(e.message) ? "通信に失敗しました。接続を確認して、もう一度お試しください。" : e?.message || String(e));
$("errorclose").onclick = () => ($("error").hidden = true);

/** 時間のかかる仕事を 1 度に 1 つだけ動かす。中止されたら alive() が例外を投げて抜ける */
let quit = null; // 今の仕事の通信をやめる
async function work(fn, stopped) {
  if (busy) return; const id = ++job, net = (quit = new AbortController()), alive = () => { if (id !== job) throw Object.assign(new Error(), { aborted: true }); }; alive.signal = net.signal;
  $("error").hidden = true; setBusy(true);
  try { await fn(alive, (text, done, measure, from) => { alive(); status(text, done, measure, from); }); if (id === job) { setBusy(false); people(); } }
  catch (e) { if (id !== job || e?.aborted) return; console.error(e); setBusy(false); stopped(reason(e)); } finally { net.abort(); }
}

/* ---- 文字起こし ---- */
const suffix = "（途中まで）";
const saveMessage = $("cancelnote").textContent;
function saveNote() {
  $("cancelnote").hidden = false;
  $("cancelnote").classList.toggle("failed", !$("unsaved").hidden);
  $("cancelnote").textContent = $("unsaved").hidden ? saveMessage : "自動保存できません。この画面を閉じずに、最後に書き出してください。";
}
function fixPrefix() { state.resume = { ...state.resume, tail: null, fixed: state.ss.length }; }

/** 認識中の塊は含めず、語と再開位置を一緒に確定する。 */
function checkpoint(final = false) {
  if (!pending?.cursor) return;
  const { ss, tail, cursor, info } = pending, prev = state.resume;
  state.ss = ss;
  if (final) {
    if (prev?.autoTitle && state.title.endsWith(suffix)) state.title = state.title.slice(0, -suffix.length);
    state.audioKey = info.key; state.resume = null; state.skipped = cursor.skipped || null;
  } else {
    if (!prev && info.autoTitle) state.title += suffix;
    state.resume = { ...info, ...cursor, tail };
  }
  pending.cursor = null; pending.at = performance.now();
  keep(); flush();
}

async function transcribe(f, resume = false) {
  if (!f || busy) return;
  if (resume) { settle(); if (!state.resume) return; }
  else if (!(await leave("今の文字起こしは保存できていません。閉じて新しいファイルを始めますか？"))) return;
  return work(async (alive, put) => {
    if (!resume) {
      own(null); file = f; reset(); editor.clear();
      Object.assign(state, { id: newId(), title: f.name.replace(/\.[^.]+$/, "") || f.name, duration: 0, created: Date.now(), ss: [], names: [], peaks: null, audioKey: null, max: $("diarize").checked ? +$("count").value : 0, resume: null, skipped: null }); unsaved = false;
    } else editor.closeSearch();
    const prev = state.resume, separate = prev ? prev.diar || state.names.length > 0 : $("diarize").checked;
    $("workname").textContent = f.name; $("steps").lastElementChild.hidden = !separate; dock(false); view("work"); scrollTo(0, 0);
    step("read"); say("音声を読み込んでいます"); put("音声を読み込んでいます");
    if (!resume) {
      player.open(null); const mine = await hold(state.id);
      if (alive.signal.aborted) mine?.(); alive();
      if (!mine) throw new Error("履歴を開けませんでした。もう一度お試しください。");
      own(mine);
    }
    const pcm = await decode(f, d => put("音声を読み込んでいます", d)); alive();
    const duration = pcm.length / RATE, key = audioKey(pcm), changed = prev && key !== prev.key;
    const tooShort = prev && (prev.offset >= pcm.length || prev.last > duration || state.ss.at(-1)?.end > duration);
    if (tooShort || (changed && !similarRecording(state, pcm))) {
      file = null; player.open(null); diar.result = null;
      show(); fail("同じ音声を確認できませんでした。「続きから文字起こし」で元のファイルを選び直してください。"); return;
    }
    if (changed && !confirm("音声が少し違いますが、同じ録音として続きから文字を起こしますか？")) { show(); return; }
    file = f; diar.result = null;
    if (resume) { forgetUndo(); editor.clear(); editor.draft(state.ss); }
    state.duration = duration; state.peaks = peaksOf(pcm); dock(true); player.open(f); player.show(state);
    if (changed) { state.resume = { ...prev, key }; keep(); flush(); }
    step("asr"); put("認識の準備をしています"); await asr.load(loading("認識に必要なデータ", put), alive.signal); alive();
    if (separate) prefetch(DIAR, null, alive.signal).catch(() => {}); // 文字起こしの間に裏で取っておく。だめなら話者分けのときに取り直す
    const total = clock(state.duration), from = (prev?.offset || 0) / pcm.length;
    stage.at = performance.now(); say("文字を起こしています"); put(`文字を起こしています ${clock(from * state.duration)} / ${total}`, from);
    const info = { key, diar: separate, autoTitle: prev?.autoTitle ?? !state.title.endsWith(suffix), fixed: prev?.fixed || 0 };
    pending = { info, ss: state.ss, tail: prev?.tail, cursor: null, at: 0 };
    await asr.run(pcm, (words, done, cursor) => {
      alive(); put(`文字を起こしています ${clock(cursor.offset / RATE)} / ${total}`, done, true, from);
      if (words.length) {
        const at = pending.tail?.at ?? pending.ss.length;
        Object.assign(pending, appendWords(pending.ss, pending.tail, words, dict.apply, duration));
        editor.draft(pending.ss.slice(at), at);
      } else if (!state.resume && !pending.cursor) return;
      pending.cursor = cursor;
      if (done < 1 && (!pending.at || performance.now() - pending.at >= 15000)) { checkpoint(); saveNote(); }
    }, { resume: prev || undefined });
    alive(); const released = asr.finish();
    if (!pending.cursor) throw new Error("話し声が見つかりませんでした。音の入ったファイルか確かめてください。");
    checkpoint(true); pending = null; await released; alive();
    warnSkipped(state.skipped);
    if (separate) try { await split(state.max, pcm, alive, put, info.fixed); } catch (e) { if (e.aborted) throw e; console.error(e); fail(`話者を分けられませんでした。文字起こしはそのまま使えます。（${reason(e)}）`); }
    finished(); say("文字起こしが完了しました");
  }, text => { if (pending?.cursor || state.resume || state.ss.length) { partial(); fail(`途中で止まりました。ここまでの文章は使えます。（${text}）`); } else { blank(); fail(text); } });
}
$("resume").onclick = () => { if (!busy && state.resume) file ? transcribe(file, true) : $("attach").click(); };
function finished() { if (!/firefox/i.test(navigator.userAgent)) navigator.storage?.persist?.().catch(() => {}); // 履歴やモデルを勝手に消されにくくする(Firefox は確認を出すので頼まない)
  if (!player.ready && !attached) player.open(file); // 待つ間に聞いていれば、そのまま続ける
  const on = editor.following(); show(); on ? editor.reveal() : scrollTo(0, 0); $("result").focus({ preventScroll: true }); } // 聞きながら追っていたら、続きの所を見せる
/** 途中で終わったとき、そこまでを編集・書き出しできる結果として残す */
function partial() { checkpoint(); pending = null; finished(); }

/** 保存できない間は、書き出しを開いても話者分けを始めない。 */
async function beforeSplit(initial, alive, put) {
  await (initial ? writing : flush()); alive();
  if (!unsaved) return;
  if (diar.result) { $("workname").textContent = state.title; view("work"); }
  $("cancelnote").hidden = $("nextstep").hidden = true;
  output.wait(initial);
  while (unsaved) {
    const message = "保存できませんでした。先に書き出してください。";
    put(message, 1); say(message);
    $("status").classList.add("failed");
    $("retrySave").hidden = $("skipSave").hidden = false;
    const retry = await new Promise(resolve => {
      const done = e => {
        alive.signal.removeEventListener("abort", done);
        $("retrySave").onclick = $("skipSave").onclick = null;
        $("retrySave").hidden = $("skipSave").hidden = true;
        $("status").classList.remove("failed");
        resolve(e.target === $("retrySave"));
      };
      alive.signal.addEventListener("abort", done);
      $("retrySave").onclick = $("skipSave").onclick = done;
    });
    alive();
    if (!retry) break;
    put("保存しています");
    await flush(); alive();
  }
}

async function split(max, pcm, alive, put, fixed = 0) {
  const initial = pcm !== null;
  await beforeSplit(initial, alive, put); alive();
  if (!diar.result && !initial) {
    step("read"); put("音声を読み込んでいます");
    pcm = await decode(file, d => put("音声を読み込んでいます", d)); alive();
    if (attached && !attached.approved) { // 長さの違いを承知で選んだ音声は、そのまま使う
      const match = recordingMatch(state, pcm);
      if (match === "different") {
        attached = { match: false };
        player.notice("同じ録音を確認できませんでした。元の音声を選び直してください。"); return false;
      }
      if ((match === "similar" && !confirm("長さと波形がよく似ています。同じ録音として話者を分けますか？")) ||
          (match === "unknown" && !confirm("同じ録音か確認できません。元の音声であることを確かめてください。この音声で話者を分けますか？"))) {
        player.notice("話者はそのままです。元の音声を選び直せます。"); return false;
      }
    }
  }
  step("diar"); const early = !diar.result && state.ss.length > 0;
  say(early ? "話者を分けています。文字起こしは先に書き出せます" : "話者を分けています");
  if (!diar.result) {
    if (early) output.wait(initial);
    put("話者を分ける準備をしています");
    await diar.separate(pcm, loading("話者分けに必要なデータ", put), d => {
      if (!d) stage.at = performance.now();
      put(`話者を分けています ${pct(d)}`, d, true);
    }, alive.signal); alive();
  }
  const { turns } = diar.turns(max);
  const flat = sentences(state.ss.slice(fixed).flatMap(s => s.words), turns, state.duration);
  if (fixed) {
    Object.assign(state, resumeSpeakers(state.ss.slice(0, fixed), flat, turns, state.names));
  } else {
    const order = [...new Set(flat.map(s => s.speaker).filter(k => k >= 0))];
    const ss = flat.map(s => ({ ...s, speaker: order.indexOf(s.speaker) }));
    state.names = carry(ss, order.length); state.ss = ss;
  }
  state.max = max;
  if (state.resume) fixPrefix();
  keep(); return true;
}
/** 分け直す前に付けた名前を、発言がいちばん重なる話者に引き継ぐ */
function carry(ss, n) {
  const names = Array(n).fill(""); if (!state.names.some(Boolean)) return names;
  const before = state.ss.flatMap(s => s.words.map(() => s.speaker)), table = new Map(); let i = 0;
  for (const s of ss) for (const w of s.words) { const o = before[i++]; if (state.names[o]) table.set(`${o},${s.speaker}`, (table.get(`${o},${s.speaker}`) || 0) + w.text.length); }
  const used = new Set(); for (const [key] of [...table].sort((a, b) => b[1] - a[1])) { const [o, k] = key.split(",").map(Number); if (k >= 0 && !names[k] && !used.has(o)) { names[k] = state.names[o]; used.add(o); } }
  return names;
}
$("resplit").onclick = () => {
  if (busy || !canSplit()) return;
  settle(); const before = snap(), max = +$("recount").value, long = !diar.result; if (long) { $("workname").textContent = state.title; $("steps").lastElementChild.hidden = false; dock(player.ready); view("work"); }
  work(async (alive, put) => {
    const fixed = state.names.length ? 0 : state.resume?.fixed || 0;
    if (!await split(max, null, alive, put, fixed)) { show(); say("話者を分け直しませんでした"); return; }
    past.push(before); show(); say("話者を分けました");
    if (!$("export").open) toast(`${state.names.length}人に分けました`, ["元に戻す", () => change.undoIf(before)]);
  }, text => { dock(true); view("result"); fail(`話者を分けられませんでした。文字起こしはそのまま使えます。（${text}）`); });
};
$("cancel").onclick = () => {
  job++; quit?.abort(); asr.stop(); diar.stop(); setBusy(false);
  if (pending?.cursor || state.resume || state.ss.length) {
    say(stage.name !== "diar" ? "文字起こしを中止しました。ここまでの文章は残ります" : "話者分けを中止しました。文章はそのまま使えます"); partial();
  } else { say("中止しました"); home(); }
};

/* ---- 音声の付け直し(保存した文字起こしを開いたとき) ---- */
const canSplit = () => !!(diar.result || file) && (!attached || attached.match === true || attached.approved === true);
async function checkLength(seconds) {
  const item = attached;
  if (!item || item.approved || item.decoding) return;
  item.match = durationMatch(state.duration, seconds);
  if (item.match === null) {
    item.decoding = true; people(); player.notice("音声の長さを確認しています。");
    try { seconds = (await decode(file)).length / RATE; } catch { seconds = NaN; }
    if (item !== attached) return; // 選び直した場合は古い結果を使わない
    item.decoding = false; item.match = durationMatch(state.duration, seconds);
  }
  if (item.match === null) player.notice("この音声は再生できません。長さを確認できないため、話者を分け直せません。");
  else if (!item.match) player.notice(`長さが違います（保存時 ${clock(state.duration)}、選んだ音声 ${clock(seconds)}）。別の音声かもしれません。`, true);
  else player.notice(player.ready ? "" : "この音声は再生できませんが、話者は分け直せます。");
  people();
}
$("attach").onchange = () => {
  const f = $("attach").files[0]; $("attach").value = ""; if (!f || busy) return;
  if (state.resume) return transcribe(f, true);
  settle(); file = f; attached = { match: null }; diar.result = null;
  player.open(f); player.notice("音声の長さを確認しています。"); editor.render(); people();
};
player.audio.onloadedmetadata = () => { if (attached && attached.match === null) checkLength(player.audio.duration); };
$("useaudio").onclick = () => {
  if (busy || attached?.match !== false || !confirm("長さが違う音声です。分け直すと、今の話者の割り当てが上書きされます。この音声を使いますか？")) return;
  attached.approved = true; player.notice(player.ready ? "" : "この音声は再生できませんが、話者は分け直せます。"); people();
};

/* ---- 最初の画面と履歴 ---- */
const day = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
const MAX = 30;
/** 古いものから MAX 件に収める。別のタブで開いているものは残し、次の機会に片付ける */
async function trim() {
  const extra = async () => (await history.list()).slice(MAX).map(r => r.id);
  for (const id of await extra()) await using(id, async () => { if ((await extra()).includes(id) && !rescued().includes(id)) await history.remove(id); });
}
async function recent() {
  let list = []; try { await trim(); list = await history.list(); } catch (e) { console.warn("履歴を開けません:", e); }
  $("recent").hidden = !list.length;
  $("recentlist").replaceChildren(...list.map(r => el("li", {},
    el("button", { type: "button", className: "open", onclick: () => reopen(r.id) }, el("strong", { textContent: r.title }), el("span", { className: "sub", textContent: [day.format(r.updated), r.offset ? `途中（${clock(r.offset / RATE)}／${clock(r.duration)}）` : span(r.duration), r.speakers && `${r.speakers}人`].filter(Boolean).join("・") })),
    el("button", { type: "button", className: "quiet icon", title: "削除", attr: { "aria-label": `「${r.title}」を削除` }, onclick: () => drop(r) }, icon("trash")))));
}
const dropping = new Set(); let wiped = 0; // wiped: 「すべて削除」の回数。それより前に消したものは、元に戻せなくする
async function drop({ id, title }) {
  if (dropping.has(id)) return; dropping.add(id); const era = wiped; let whole;
  try {
    const ok = await using(id, async () => { whole = await latest(id); await history.remove(id); }); if (!ok) return void toast("別のタブで開いているので、削除できません。");
    await recent(); if (whole && era === wiped) toast(`「${title}」を削除しました`, ["元に戻す", async () => {
      try { await using(id, async () => { if (era === wiped && !(await latest(id))) await history.put(whole); if (era !== wiped) await history.remove(id); }); } catch (e) { console.warn(e); toast("元に戻せませんでした。"); } recent();
    }]);
  } catch (e) { console.warn(e); toast("削除できませんでした。"); } finally { dropping.delete(id); }
}
async function reopen(id) {
  const me = ++visit, mine = await hold(id, 800); if (!mine) return void (me === visit && toast("この文字起こしは別のタブで開いています。そのタブで続けてください。"));
  let r; try { r = await latest(id); } catch (e) { console.warn(e); } if (me !== visit || busy) return mine(); if (!r) { mine(); toast("開けませんでした。"); return recent(); } own(mine);
  file = null; diar.result = null; reset(); Object.assign(state, { id: r.id, title: r.title, duration: r.duration, created: r.created, ss: r.ss, names: r.names, peaks: r.peaks, audioKey: r.audioKey || null, max: r.max || 0, resume: r.resume || null, skipped: r.skipped || null }); unsaved = false; $("error").hidden = true; player.open(null); show();
  warnSkipped(r.resume?.skipped || r.skipped); scrollTo(0, 0);
}
$("clearall").onclick = async () => { if (!confirm("最近の文字起こしをすべて削除しますか？ 元には戻せません。")) return; wiped++; hush(); let left = 0;
  try { for (const id of new Set([...(await history.list()).map(r => r.id), ...rescued()])) if (!(await using(id, async () => { await history.remove(id); store.remove(RESCUE + id); }))) left++; } catch (e) { console.warn(e); toast("削除できませんでした。"); }
  if (left) toast(`別のタブで開いている${left}件は残しました。`); recent(); };
/** 何も開いていない最初の画面にする */
function blank() {
  player.open(null); editor.clear(); reset(); Object.assign(state, { id: null, ss: [], names: [], peaks: null, audioKey: null, max: 0, resume: null, skipped: null }); $("error").hidden = true; own(null); player.show(state); for (const id of ["preview", "exname", "exnotice", "workname", "names"]) $(id).replaceChildren(); $("title").value = ""; unsaved = false; file = null; diar.result = null; view("start"); opts();
}
async function home() {
  if (busy || !(await leave("今の文字起こしは保存できていません。閉じますか？"))) return;
  blank(); scrollTo(0, 0); await recent();
}
$("home").onclick = $("another").onclick = home;

/* ---- 入力 ---- */
$("file").onchange = () => { const f = $("file").files[0]; $("file").value = ""; transcribe(f); };
const files = e => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragover", e => { if (!files(e)) return; e.preventDefault(); if (!busy && !$("intro").open) document.body.classList.add("over"); });
addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("over"); });
addEventListener("drop", e => { if (!files(e)) return; e.preventDefault(); document.body.classList.remove("over"); if (busy || $("intro").open) return; const fs = e.dataTransfer.files; if (fs.length > 1) toast("1度に1ファイルずつ処理します。最初のファイルを始めます。"); transcribe(fs[0]); });
addEventListener("beforeunload", e => { const safe = rescue(); if (!safe || (busy && !state.resume && !state.ss.length)) e.preventDefault(); });
addEventListener("pagehide", () => { rescue(); flush(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) { if (pending) rescue(); if (unsaved) flush(); } else if (document.body.dataset.view === "start") recent(); }); // 戻ったら一覧を新しくする
addEventListener("keydown", e => {
  const v = document.body.dataset.view; if (e.isComposing || (v !== "result" && v !== "work") || document.querySelector("dialog[open]")) return;
  const t = e.target, typing = t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && (!typing || t.classList.contains("who")) && !busy) { e.preventDefault(); change.undo(); }
  else if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  else if (e.key === " " && !/^(BUTTON|SUMMARY|A)$/.test(t.tagName) && player.ready) { e.preventDefault(); player.toggle(); }
  else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && player.ready && t.getAttribute("role") !== "slider") { e.preventDefault(); player.seek(player.time + (e.key === "ArrowLeft" ? -5 : 5)); }
});
for (const d of document.querySelectorAll("dialog")) { d.addEventListener("click", e => { if (e.target === d) d.close(); }); for (const b of d.querySelectorAll("[data-close]")) b.onclick = () => d.close(); }

// 話者分けのデータは大きいので、最初は使わない設定にする。データが保存済みか、前に選んでいればそれに従う
let asked = 0;
const opts = async () => {
  const on = $("diarize").checked, me = ++asked; $("countbox").hidden = !on; const [a, d] = await Promise.all([modelSize(ASR), modelSize(DIAR)]).catch(() => []); if (me !== asked) return; const n = on ? a + d : a;
  $("size").textContent = n ? `初回は約${mb(n)} MBをダウンロードします` : n === 0 ? "準備ができています。すぐに始められます" : "";
};
let touched = false; $("count").onchange = () => { touched = true; };
$("diarize").onchange = () => { touched = true; store.set("diarize", $("diarize").checked ? "1" : "0"); opts(); };
export function start({ file, on, count }) {
  setupIntro(player);
  $("file").value = ""; $("count").value = count || "0";
  const saved = store.get("diarize");
  $("diarize").checked = on ?? (saved === "1");
  if (on !== undefined || count) $("diarize").onchange();
  else if (saved) opts();
  else hasModel("diar").catch(() => false).then(has => {
    if (!touched && !visit) $("diarize").checked = has;
    opts();
  });
  restore().then(recent); $("stuck").remove();
  if (file) transcribe(file);
  isolate();
}
$("recount").append(...[...$("count").options].map(o => o.cloneNode(true))); 
const narrow = matchMedia("(max-width: 900px)"); $("side").open = !narrow.matches; narrow.addEventListener("change", () => { $("side").open = !narrow.matches; });

// COOP/COEP を付けられない静的ホスティングでも並列計算を使えるようにする
function isolate() {
  if (self.crossOriginIsolated || !self.isSecureContext || !navigator.serviceWorker) return;
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    let tried = true; try { tried = sessionStorage.getItem("coi") === "1"; sessionStorage.setItem("coi", "1"); } catch {}
    if (!tried && !visit && !touched && navigator.userActivation?.hasBeenActive === false) location.reload();
  }).catch(e => console.warn("sw.js:", e));
}
