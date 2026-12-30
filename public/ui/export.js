// 書き出しの画面。形式と入れるものを選び、見てから、コピーかファイルに保存する。
import { $, el, store, toast } from "./dom.js";
import { fileName, toCsv, toJson, toMd, toSrt, toTxt, toVtt } from "../lib/export.js";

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
  let kind = FORMATS.some(f => f[0] === store.get("format")) ? store.get("format") : "md";
  const want = { extimes: store.get("extimes") !== "0", exnames: store.get("exnames") !== "0" }; // 選べない形式を見ても、選んだ内容は覚えておく
  const label = k => FORMATS.find(f => f[0] === k)[1];
  function make(k) {
    const o = { times: want.extimes, speakers: want.exnames && state.names.length > 0, title: state.title, duration: state.duration, people: people() };
    return { md: toMd, txt: toTxt, srt: toSrt, vtt: toVtt, csv: toCsv, json: toJson }[k](state.ss, name, o);
  }
  async function copy(k) {
    editor.finish(); try { await navigator.clipboard.writeText(make(k)); toast(`${label(k)}でコピーしました`); } catch (e) { console.warn(e); toast("コピーできませんでした。「書き出す」からファイルに保存してください。"); }
  }
  function show() {
    const timed = !!FORMATS.find(f => f[0] === kind)[3].times; const some = state.names.length > 0;
    $("extimes").disabled = !timed; $("extimes").checked = !timed || want.extimes; $("extimes").previousElementSibling.textContent = timed ? "時刻" : "時刻（必ず入ります）";
    $("exnames").disabled = !some; $("exnames").checked = some && want.exnames; $("exnames").previousElementSibling.textContent = some ? "話者の名前" : "話者の名前（分けていません）"; const text = make(kind).replace(/^\ufeff/, "");
    $("preview").textContent = text.length > 6000 ? `${text.slice(0, 6000)}\n…（続きは省略して表示しています）` : text; $("preview").scrollTop = 0; $("exname").textContent = fileName(state.title, kind);
  }
  const pickOne = k => { kind = k; store.set("format", k); show(); };
  $("formats").append(...FORMATS.map(([k, title, hint]) => el("label", { className: "format" }, el("input", { type: "radio", name: "format", value: k, checked: k === kind, onchange: () => pickOne(k) }), el("strong", { textContent: title }), el("span", { className: "sub", textContent: hint }))));
  for (const id of ["extimes", "exnames"]) $(id).onchange = () => { want[id] = $(id).checked; store.set(id, want[id] ? "1" : "0"); show(); };
  $("openexport").onclick = () => { editor.finish(); editor.hideSel(); show(); $("export").showModal(); };
  $("copy").onclick = () => copy(kind === "txt" ? "txt" : "md"); $("excopy").onclick = () => copy(kind);
  $("exsave").onclick = () => { save(make(kind), fileName(state.title, kind), MIME[kind]); $("export").close(); toast("ファイルに保存しました"); };
}
