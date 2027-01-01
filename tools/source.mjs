// ustar の通常ファイルだけを名前順に並べる。時刻、所有者、実行環境の情報は記録しない。
import { readFile, readdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { legacy } from "./pack.mjs";

export const archive = "public/source.tar.gz";
export const introFiles = ["public/media/intro.mp4", "public/media/intro.png"];
const oldParts = [...legacy.keys()].filter(path => path.startsWith("public/data/"));
const note = `モデルの断片は同じサイトの /data/ にあります。
public/lib/assets.js にある各 path のファイルを public/data/ に置いてください。
${oldParts.length ? "旧タブ向けの配信を含めて公開前検査をする場合は、次の断片も同じ場所に置いてください。\n" + oldParts.join("\n") + "\n" : ""}node tools/pack.mjs --unpack で断片を検証し、元のファイルを models/ に復元できます。
紹介動画とサムネイル（${introFiles.join("、")}）は Apache-2.0 の対象外のため、このアーカイブには含めていません。
npm start で起動できます。詳しくは README.md をお読みください。
`;

async function collect(dir, paths) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = dir + "/" + item.name;
    if (item.name.startsWith(".") || ["node_modules", "target"].includes(item.name) || ["public/data", ...introFiles, archive].includes(path)) continue;
    if (item.isDirectory()) await collect(path, paths);
    else if (item.isFile()) paths.push(path);
    else throw new Error("通常ファイルではありません " + path);
  }
}

function header(path, size) {
  const h = Buffer.alloc(512);
  if (Buffer.byteLength(path) > 100) throw new Error("ソースのパスが長すぎます " + path);
  const octal = (offset, width, value) => h.write(value.toString(8).padStart(width - 1, "0"), offset);
  h.write(path);
  octal(100, 8, path.endsWith(".sh") ? 0o755 : 0o644);
  octal(108, 8, 0); octal(116, 8, 0); octal(124, 12, size); octal(136, 12, 0);
  h.fill(32, 148, 156); h.write("0", 156); h.write("ustar\0" + "00", 257);
  octal(148, 7, h.reduce((a, b) => a + b, 0));
  h[154] = 0;
  return h;
}

export async function source() {
  const paths = ["SOURCE-NOTE.txt", "serve.mjs", "package.json", "wrangler.jsonc", "README.md", ...(await readdir(".")).filter(f => f.startsWith("LICENSE"))];
  for (const dir of ["docs", "engine", "public", "tools", "test"]) await collect(dir, paths);
  const blocks = [];
  for (const path of paths.sort()) {
    const b = path === "SOURCE-NOTE.txt" ? Buffer.from(note) : await readFile(path);
    // web_user は ORT の仮想環境の既定値なので除く。
    if (/(?:\/(?:Users|private\/tmp)\/|\/home\/(?!web_user")|[A-Z]:\\Users\\)/i.test(b.toString("latin1"))) throw new Error("個人のパスを確認してください " + path);
    blocks.push(header(path, b.length), b, Buffer.alloc((512 - b.length % 512) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const b = gzipSync(await source(), { level: 9 });
  await writeFile(archive, b);
  console.log(archive, b.length, "bytes");
}
