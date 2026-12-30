// app.js を読み込む。古いブラウザや、公開の入れ替え中で読み込めないときに、何も言わず動かなくなるのを防ぐ。
// 古いブラウザでも読めるように、昔からある書き方だけを使う。
// 暗号化されていない接続では、並列計算や履歴の保護が使えないので開き直す。
if (location.protocol === "http:" && location.hostname === "mojihodai.com") location.replace("https:" + location.href.slice(5));
else (function () {
  // フォームの復元値は使わず、読み込み中に選んだものだけを引き渡す。
  var pending = {}, get = function (id) { return document.getElementById(id); };
  function pick(file) {
    if (!file || !pending) return;
    pending.file = file;
    if (get("size")) get("size").textContent = "文字起こしの準備をしています";
  }
  function change(e) {
    var t = e.target;
    if (t.id === "file") { pick(t.files[0]); t.value = ""; }
    if (t.id === "diarize") { pending.on = t.checked; get("countbox").hidden = !t.checked; }
    if (t.id === "count") pending.count = t.value;
  }
  function drag(e) {
    if (!e.dataTransfer || !Array.prototype.includes.call(e.dataTransfer.types, "Files")) return;
    e.preventDefault();
    if (e.type === "drop") pick(e.dataTransfer.files[0]);
  }
  function clear() { pending = {}; }
  addEventListener("pagehide", clear);
  addEventListener("change", change);
  addEventListener("dragover", drag);
  addEventListener("drop", drag);
  document.addEventListener("DOMContentLoaded", function () {
    import("./app.js").then(function (app) {
      removeEventListener("pagehide", clear);
      removeEventListener("change", change);
      removeEventListener("dragover", drag);
      removeEventListener("drop", drag);
      app.start(pending);
    }).catch(function (e) {
      console.error(e);
      removeEventListener("pagehide", clear);
      removeEventListener("change", change);
      pending = null;
      get("file").disabled = true;
      get("size").textContent = "";
      get("errortext").textContent = e.unsupported ? "このブラウザでは動きません。新しい版のChrome、Edge、Safari、Firefoxで開いてください。" : "画面を読み込めませんでした。ページを再読み込みしてください。直らないときは、新しい版のChrome、Edge、Safari、Firefoxで開いてください。";
      get("error").hidden = false;
      get("stuck").remove();
    });
  }, { once: true });
})();
