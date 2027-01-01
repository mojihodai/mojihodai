import { readdir, readFile, stat } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { files, verify } from "./pack.mjs";
import { archive, introFiles, source } from "./source.mjs";
import { parseHeaders } from "../serve.mjs";

const fail = reason => { throw new Error(reason); };
const read = path => readFile(path, "utf8");
const allowed = (obj, keys) => {
  for (const key of Object.keys(obj)) if (!keys.includes(key)) fail("静的配信に不要な設定があります " + key);
};

async function config() {
  const w = JSON.parse(await read("wrangler.jsonc"));
  allowed(w, ["name", "compatibility_date", "assets", "routes", "workers_dev", "preview_urls"]);
  if (w.assets?.directory !== "./public" || w.assets.not_found_handling !== "404-page") fail("静的アセットの設定が違います");
  allowed(w.assets, ["directory", "not_found_handling"]);
  const text = await read("public/_headers"), lines = text.split(/\r?\n/);
  if (lines.filter(l => l.trim().startsWith("/")).length > 100 || lines.some(l => l.length > 2000)) fail("_headers の規則数または行の長さが上限を超えています");
  const headers = parseHeaders(text), h = headers("/");
  if (!h["content-security-policy"]?.split(";").some(s => s.trim() === "connect-src 'self' blob: data:")) fail("外部通信を防ぐ CSP を確認してください");
  if (headers("/data/test.bin")["cache-control"] !== "public, max-age=31536000, immutable") fail("断片のキャッシュ設定が違います");
  for (const path of introFiles) {
    if (headers(path.slice("public".length))["cache-control"] !== "public, max-age=3600, must-revalidate") fail("紹介動画のキャッシュ設定が違います " + path);
  }
}

async function inspect(dir) {
  let count = 0;
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = dir + "/" + item.name;
    if (item.name.startsWith(".") || ["node_modules", "models", "_worker.js", "functions", "_redirects", ...Object.values(files)].includes(item.name) || /\.(?:onnx(?:_data)?|gguf|tzf|safetensors)(?:\.gz)?$/i.test(path)) fail("公開に不要なファイルです " + path);
    if (item.isDirectory()) { count += await inspect(path); continue; }
    if (!item.isFile()) fail("通常ファイルではありません " + path);
    if ((await stat(path)).size > 25 * 1024 ** 2) fail("25 MiB を超えています " + path);
    count++;
    if (/\.(?:m?js|html|css|svg)$/i.test(path)) {
      // ライセンスやエラー文中の参考リンク、SVG の名前空間、ソースコードと作者へのリンク、このサイト自身の URL は通信先ではない。
      const code = (await read(path)).replaceAll("http://www.w3.org/2000/svg", "").replaceAll('<a href="https://github.com/mojihodai/mojihodai" ', "<a ").replaceAll('<a href="https://x.com/ouchi" ', "<a ").replaceAll(/(?:content|href)="https:\/\/mojihodai\.com\/[a-z.]*">/g, ">");
      if (/["'`(=]\s*(?:https?:|wss?:)?\/\/[\w[]/i.test(code)) fail("外部 URL への通信を確認してください " + path);
    }
  }
  return count;
}

try {
  await config();
  const count = await inspect("public");
  if (count > 20000) fail("20,000 ファイルを超えています");
  for (const f of ["LICENSE", "public/LICENSE.txt", "public/THIRD_PARTY.txt", "public/vendor/runtime-notices.txt", "public/index.html", "public/404.html", "public/app.js", ...introFiles, "engine/src/lib.rs", "engine/web/build.sh",
    "engine/CHIBI-LICENSE", "engine/Cargo.lock", "engine/timing.patch", "engine/crates/asr-v2/src/web.rs", "engine/crates/core/src/lib.rs",
    "public/lib/chibi.js", "public/workers/asr-v2.js", "public/vendor/chibi.js", "public/vendor/chibi.wasm", "public/vendor/chibi-relaxed.wasm", "test", archive]) {
    if (!await stat(f).then(s => s.size > 0, () => false)) fail("必要なファイルがありません " + f);
  }
  for (const f of ["public/LICENSE.txt", "engine/LICENSE"]) if (await read(f) !== await read("LICENSE")) fail("ライセンスの全文が LICENSE と違います " + f);
  await verify();
  if (!gunzipSync(await readFile(archive)).equals(await source())) fail("配布用ソースが一致しません。npm run source を実行してください");
  console.log("公開前の検査に合格しました", count, "ファイル");
} catch (e) {
  console.error("公開前の検査に失敗しました", e.message); process.exitCode = 1;
}
