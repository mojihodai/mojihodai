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

// v1.7.0 の開いたままのタブ専用。移行後はこの一覧を空にし、該当ファイルを外す。
export const legacy = new Map([
  ["public/workers/asr.js", "8d700fb0ea5eb5d5d94ada49c71817114dde8df2cc51cea170098162b9825bdf"],
  ["public/workers/asr-helper.js", "988202872dbee49c531d58c44fba7f92ddba9fc4e88b97838936743a631bdc4a"],
  ["public/vendor/tinyasr-mt-relaxed.wasm", "d27660dc641f787e3ae72af317c05d1010294c6707b1b8f799ac2d4b5bff6263"],
  ["public/vendor/tinyasr-mt.wasm", "bb0ccc464cd8804cab5712239f4dc232ca7815127fc621c848ed4bd2f09fc6b0"],
  ["public/vendor/tinyasr-relaxed.wasm", "1f556be2bf7d337e7d6fa60d725675f158094db658ca50a5ec9ae3f012b91754"],
  ["public/vendor/tinyasr.wasm", "401be4e010be009c5446c6d3aa5885c20453e2f119f2c960e8412a325a2fcf72"],
  ["public/data/b8bb4d85f893c2a4.bin", "b8bb4d85f893c2a4aecb840836d06ecc2566c6cda7520b4c7552682419c75fe2"],
  ["public/data/e5f0ebe43a0ac124.bin", "e5f0ebe43a0ac124d60ede71f183ed692027719d5441e6a626f4e30108b17589"]
]);

async function verifyLegacy(required) {
  for (const [path, sha256] of legacy) {
    // 手元の再梱包や復元は現行版だけでもできる。公開時は全件必須。
    let bytes;
    try { bytes = await readFile(path); }
    catch (e) { if (!required && e.code === "ENOENT") continue; throw e; }
    if (hash(bytes) !== sha256) throw new Error("旧版のファイルが一致しません " + path);
  }
}

export async function pack() {
  await verifyLegacy(false);
  await mkdir("public/data", { recursive: true });
  const assets = {}, used = new Map();
  for (const [name, file] of Object.entries(files)) {
    const raw = await readFile("models/" + file);
    const gzip = raw[0] === 31 && raw[1] === 139, data = gzip ? raw : gzipSync(raw, { level: 9 });
    if (gzip) gunzipSync(raw);
    const parts = [];
    for (let i = 0; i < data.length; i += limit) {
      const part = data.subarray(i, i + limit), sha256 = hash(part), path = pathFor(sha256);
      if (legacy.has("public" + path) || (used.has(path) && used.get(path) !== sha256)) throw new Error("断片の名前が重複しました " + path);
      used.set(path, sha256);
      await writeFile("public" + path, part);
      parts.push({ path, size: part.length, sha256 });
    }
    assets[name] = { ...(name === "asr" ? { format: "gguf" } : {}), size: data.length, sha256: hash(raw), gzip, parts };
  }
  await writeFile(manifest, prefix + JSON.stringify(assets, null, 2) + ";\n");
  for (const f of await readdir("public/data")) {
    if (/^[a-f0-9]{16}\.bin$/.test(f) && !legacy.has("public/data/" + f) && !used.has("/data/" + f)) await unlink("public/data/" + f);
  }
}

// 復元と公開前検査で同じ照合を行う。マニフェストは実行しない。
export async function verify(restore = false) {
  const js = await readFile(manifest, "utf8");
  if (!js.startsWith(prefix) || !js.endsWith(";\n")) throw new Error("assets.js の形式が不正です");
  const assets = JSON.parse(js.slice(prefix.length, -2)), extra = new Set(await readdir("public/data"));
  if (Object.keys(assets).sort().join() !== Object.keys(files).sort().join()) throw new Error("資産の一覧が一致しません");
  if (assets.asr.format !== "gguf") throw new Error("音声認識モデルの形式が違います");
  await verifyLegacy(!restore);
  for (const f of extra) if (legacy.has("public/data/" + f)) extra.delete(f);
  if (restore) await mkdir("models", { recursive: true });
  for (const [name, file] of Object.entries(files)) {
    const { size, sha256, gzip, parts } = assets[name], chunks = [];
    for (const part of parts) {
      if (legacy.has("public" + part.path) || part.path !== pathFor(part.sha256) || !/^\/data\/[0-9a-f]{16}\.bin$/.test(part.path)) throw new Error("断片のパスが不正です " + name);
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
