// lib/asr.js が wasm-bindgen の JS と lib/chibi.js を先頭に付け、1 つの module Worker として起動する。
let detector, recognizer;
function recognize(x) {
  const vad = detector.flags(x);
  if (!vad.some(Boolean)) return [];
  const result = JSON.parse(recognizer.recognize(x, 8, undefined, [], undefined, false));
  return recognized(result, x.length / 16000, vad);
}

self.onmessage = ({ data: m }) => {
  try {
    if (m.type === "init") {
      initSync({ module: m.wasm });
      const pointer = reserve(m.model.byteLength);
      new Uint8Array(wasm_memory().buffer, pointer, m.model.byteLength).set(new Uint8Array(m.model));
      recognizer = Recognizer.from_reserved();
      detector = new Detector(new Uint8Array(m.vad));
      postMessage({ type: "ready", heap: wasm_memory().buffer.byteLength });
    } else {
      const words = recognize(level(m.pcm));
      postMessage({ type: "result", words, heap: wasm_memory().buffer.byteLength });
    }
  } catch (e) { postMessage({ type: "error", text: String(e?.message || e) }); }
};
