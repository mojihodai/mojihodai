import { $ } from "./dom.js";

export function setupIntro(player) {
  const { audio } = player;
  const button = $("openintro"), dialog = $("intro"), video = dialog.querySelector("video");
  const note = $("intronote"), retry = $("introretry");
  // 配布用ソースには動画とサムネイルを同梱しない。
  const thumb = button.querySelector("img");
  thumb.onerror = () => { $("introguide").hidden = true; };
  if (thumb.complete && !thumb.naturalWidth) thumb.onerror();
  let request = null, url = null;

  function reset() {
    request?.abort(); request = null;
    if (!url) return;
    video.pause(); video.removeAttribute("src"); video.load(); video.hidden = true;
    URL.revokeObjectURL(url); url = null;
  }
  function failed() {
    reset();
    note.textContent = "動画を読み込めませんでした。";
    retry.hidden = false;
  }
  async function load() {
    reset();
    request = new AbortController();
    const { signal } = request;
    note.textContent = "動画を読み込んでいます";
    retry.hidden = true;
    try {
      // 配信元が Range に対応しない場合も Safari で再生できるよう、全体を受け取ってから渡す。
      const response = await fetch("media/intro.mp4", { signal });
      if (!response.ok) throw new Error(response.statusText);
      const blob = await response.blob();
      if (signal.aborted || !dialog.open) return;
      url = URL.createObjectURL(blob);
      note.textContent = "";
      video.src = url; video.hidden = false;
      video.focus({ preventScroll: true });
      // 自動再生が許可されていなければ、標準の再生ボタンを使えるようにしておく。
      video.play().catch(() => {});
    } catch {
      if (!signal.aborted && dialog.open) failed();
    }
  }
  video.onerror = () => { if (dialog.open && url && video.error) failed(); };
  audio.addEventListener("play", () => { if (dialog.open) audio.pause(); });
  button.onclick = () => {
    if (dialog.open) return;
    player.stop(); dialog.showModal(); load();
  };
  retry.onclick = load;
  // close は次のフレームまで遅れることがある。対応ブラウザでは閉じる操作と同時に止める。
  dialog.addEventListener("beforetoggle", e => { if (e.newState === "closed") reset(); });
  dialog.onclose = () => {
    if (dialog.open) return; // close イベントの前に開き直した
    reset(); button.focus({ preventScroll: true });
  };
  addEventListener("pagehide", () => { dialog.close(); reset(); });
  button.disabled = false;
}
