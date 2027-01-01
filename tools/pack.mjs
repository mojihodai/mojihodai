// モデルの元ファイルは公開しない。配信するのは gzip を分割した断片だけ。
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

export const files = { asr: "chibi-asr-v2-int8.gguf", vad: "silero_vad.onnx.gz", diar: "diarization.onnx_data", diarGraph: "diarization.onnx", ort: "ort-wasm-simd-threaded.wasm" };
export const hash = b => createHash("sha256").update(b).digest("hex");
export const limit = 20 * 1024 ** 2;
const pathFor = sha => "/data/" + sha.slice(0, 16) + ".bin";
const manifest = "public/lib/assets.js", prefix = "// tools/pack.mjs で生成\nexport const assets = ";

export async function pack() {
  await mkdir("public/data", { recursive: true });
  const assets = {}, used = new Map();
  for (const [name, file] of Object.entries(files)) {
    const raw = await readFile("models/" + file);
    const gzip = raw[0] === 31 && raw[1] === 139, data = gzip ? raw : gzipSync(raw, { level: 9 });
    if (gzip) gunzipSync(raw);
    const parts = [];
    for (let i = 0; i < data.length; i += limit) {
      const part = data.subarray(i, i + limit), sha256 = hash(part), path = pathFor(sha256);
      if (used.has(path) && used.get(path) !== sha256) throw new Error("断片の名前が重複しました " + path);
      used.set(path, sha256);
      await writeFile("public" + path, part);
      parts.push({ path, size: part.length, sha256 });
    }
    assets[name] = { size: data.length, sha256: hash(raw), gzip, parts };
  }
  await writeFile(manifest, prefix + JSON.stringify(assets, null, 2) + ";\n");
  for (const f of await readdir("public/data")) {
    if (/^[a-f0-9]{16}\.bin$/.test(f) && !used.has("/data/" + f)) await unlink("public/data/" + f);
  }
}

// 復元と公開前検査で同じ照合を行う。マニフェストは実行しない。
export async function verify(restore = false) {
  const js = await readFile(manifest, "utf8");
  if (!js.startsWith(prefix) || !js.endsWith(";\n")) throw new Error("assets.js の形式が不正です");
  const assets = JSON.parse(js.slice(prefix.length, -2)), extra = new Set(await readdir("public/data"));
  if (Object.keys(assets).sort().join() !== Object.keys(files).sort().join()) throw new Error("資産の一覧が一致しません");
  if (restore) await mkdir("models", { recursive: true });
  for (const [name, file] of Object.entries(files)) {
    const { size, sha256, gzip, parts } = assets[name], chunks = [];
    for (const part of parts) {
      if (part.path !== pathFor(part.sha256) || !/^\/data\/[0-9a-f]{16}\.bin$/.test(part.path)) throw new Error("断片のパスが不正です " + name);
      const b = await readFile("public" + part.path);
      if (!b.length || b.length > limit || b.length !== part.size || hash(b) !== part.sha256) throw new Error("断片が一致しません " + part.path);
      extra.delete(part.path.slice(6)); chunks.push(b);
    }
    const data = Buffer.concat(chunks), decoded = gunzipSync(data), raw = gzip ? data : decoded;
    if (data.length !== size || hash(raw) !== sha256) throw new Error("元ファイルと一致しません " + file);
    if (restore) {
      const dest = "models/" + file;
      try { await writeFile(dest, raw, { flag: "wx" }); } catch (e) { if (e.code !== "EEXIST") throw e; }
      if (hash(await readFile(dest)) !== sha256) throw new Error("復元先に異なるファイルがあります " + dest);
    }
  }
  if (extra.size) throw new Error("不要な断片 " + [...extra].join(", "));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--unpack") await verify(true);
  else await pack();
}
