// app.js を読み込む。古いブラウザや、公開の入れ替え中で読み込めないときに、何も言わず動かなくなるのを防ぐ。
// 古いブラウザでも読めるように、昔からある書き方だけを使う。
import("./app.js").catch(function (e) {
  console.error(e);
  document.getElementById("errortext").textContent = "画面を読み込めませんでした。ページを再読み込みしてください。直らないときは、新しい版のChrome、Edge、Safari、Firefoxで開いてください。";
  document.getElementById("error").hidden = false;
});
