// 書き出しの画面。形式と入れるものを選び、見てから、コピーかファイルに保存する。
import { $, el, store, toast } from "./dom.js";
import { RATE } from "../lib/audio.js";
import { clock, fileName, toCsv, toJson, toMd, toSrt, toTxt, toVtt } from "../lib/export.js";

const FORMATS = [
  ["md", "Markdown", "Notionや議事録に", { times: true }],
  ["txt", "テキスト", "メールやメモに", { times: true }],
  ["srt", "字幕 SRT", "動画編集に", {}],
  ["vtt", "字幕 WebVTT", "Webの動画に", {}],
  ["csv", "CSV", "Excelに", {}],
  ["json", "JSON", "プログラムに", {}],
];
const MIME = { md: "text/markdown", csv: "text/csv", json: "application/json", vtt: "text/vtt" };

export function save(text, file, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })), a = el("a", { href: url, download: file }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function createExport({ state, name, people, editor }) {
  let waiting = null; // 話者分けを待つ間だけ。履歴や「元に戻す」には残さない
  const early = () => !!waiting && $("retrySave").hidden && !state.names.length;
  const until = () => state.resume ? state.resume.offset / RATE : undefined;
  const filename = () => fileName(state.title, kind, !!waiting, state.names.length > 0, until());
  let kind = FORMATS.some(f => f[0] === store.get("format")) ? store.get("format") : "md";
  const want = { extimes: store.get("extimes") !== "0", exnames: store.get("exnames") !== "0" }; // 選べない形式を見ても、選んだ内容は覚えておく
  const label = k => FORMATS.find(f => f[0] === k)[1];
  function make(k) {
    const o = { times: want.extimes, speakers: want.exnames && state.names.length > 0, title: state.title, duration: state.duration, until: until(), people: people() };
    return { md: toMd, txt: toTxt, srt: toSrt, vtt: toVtt, csv: toCsv, json: toJson }[k](state.ss, name, o);
  }
  async function copy(k) {
    editor.finish(); const run = waiting, ss = state.ss;
    try {
      await navigator.clipboard.writeText(make(k));
      if (run?.ready === state.ss && !waiting && !$("export").open) return offer(run);
      if (ss !== state.ss || run !== waiting) return;
      if (run) run.used = true;
      toast(`${label(k)}でコピーしました`);
    } catch (e) {
      console.warn(e); if (ss !== state.ss || run !== waiting) return;
      if ($("export").open) { if (kind === k) manual(); }
      else toast("コピーできませんでした。", ["全文を表示", () => { open(); manual(); }]);
    }
  }
  function manual() {
    $("preview").hidden = true; $("manual").hidden = false;
    const t = $("fulltext"); t.value = make(kind); t.focus(); t.select(); t.scrollIntoView({ block: "nearest" });
  }
  function show() {
    $("fulltext").value = ""; $("manual").hidden = true; $("preview").hidden = false;
    const timed = !!FORMATS.find(f => f[0] === kind)[3].times; const some = state.names.length > 0;
    $("extimes").disabled = !timed; $("extimes").checked = !timed || want.extimes; $("extimes").previousElementSibling.textContent = timed ? "時刻" : "時刻（必ず入ります）";
    $("exnames").disabled = !some; $("exnames").checked = some && want.exnames; $("exnames").previousElementSibling.textContent = some ? "話者の名前" : early() ? "話者の名前（分けている途中）" : "話者の名前（分けていません）"; const text = make(kind).replace(/^\ufeff/, "");
    $("preview").textContent = text.length > 6000 ? `${text.slice(0, 6000)}\n…（続きは省略して表示しています）` : text; $("preview").scrollTop = 0; $("exname").textContent = filename();
  }
  const pickOne = k => { kind = k; store.set("format", k); show(); };
  $("formats").append(...FORMATS.map(([k, title, hint]) => el("label", { className: "format" }, el("input", { type: "radio", name: "format", value: k, checked: k === kind, onchange: () => pickOne(k) }), el("strong", { textContent: title }), el("span", { className: "sub", textContent: hint }))));
  for (const id of ["extimes", "exnames"]) $(id).onchange = () => { want[id] = $(id).checked; store.set(id, want[id] ? "1" : "0"); show(); };
  let fromWork = false;
  $("export").onclose = () => {
    $("fulltext").value = "";
    if (fromWork && $("early").hidden && !$("export").open) $("openexport").focus();
  };
  const notice = () => state.resume ? `途中版（${clock(until())}まで）` : "";
  const open = () => { fromWork = !!waiting; editor.finish(); editor.hideSel(); $("exnotice").textContent = notice(); show(); $("export").showModal(); };
  $("openexport").onclick = $("earlyexport").onclick = open;
  $("copy").onclick = $("earlycopy").onclick = () => copy(kind === "txt" ? "txt" : "md"); $("excopy").onclick = () => copy(kind);
  $("exsave").onclick = () => { save(make(kind), filename(), MIME[kind]); if (waiting) waiting.used = true; $("export").close(); toast("ダウンロードを始めました"); };

  function offer(run) { run.ready = null; toast("話者分けが終わりました", ["完成版を書き出す", open]); }
  return {
    wait(initial) { waiting ??= { initial, ss: state.ss, used: false }; $("early").hidden = false; },
    finish() {
      if (!waiting) return; const run = waiting; waiting = null; $("early").hidden = true;
      const done = run.ss !== state.ss && state.names.length > 0;
      if ($("export").open) {
        show(); $("exnotice").textContent = notice() || (done ? "完成版に更新しました" : "話者分けは未完了です");
      } else if (done && run.initial) { // 分け直しでは「元に戻す」を優先。コピーがあとから終わることもある
        run.ready = state.ss; if (run.used) offer(run);
      }
    },
  };
}
