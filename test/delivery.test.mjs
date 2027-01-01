import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { files, legacy } from "../tools/pack.mjs";
import { source } from "../tools/source.mjs";
import { parseHeaders, server } from "../serve.mjs";

test("gzip の二重圧縮を避け、再現可能な断片から元のファイルを復元する", async t => {
  const cwd = await mkdtemp(resolve(".pack-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (...args) => execFileSync(process.execPath, [resolve("tools/pack.mjs"), ...args], { cwd, stdio: "pipe" });
  const data = join(cwd, "public/data"), manifest = join(cwd, "public/lib/assets.js"), raw = new Map();
  await mkdir(join(cwd, "models")); await mkdir(join(cwd, "public/lib"), { recursive: true });
  await mkdir(data); await writeFile(join(data, "0123456789abcdef.bin"), "古い断片");
  for (const f of Object.values(files)) {
    const b = f.endsWith(".gz") ? gzipSync(f) : Buffer.from(f);
    raw.set(f, b); await writeFile(join(cwd, "models", f), b);
  }
  run();
  const js = await readFile(manifest), names = await readdir(data);
  assert.equal(names.length, raw.size);
  assert.ok(!names.includes("0123456789abcdef.bin"));
  const chunks = await Promise.all(names.map(f => readFile(join(data, f))));
  assert.ok(chunks.some(b => b.equals(raw.get(files.vad))));
  run(); assert.deepEqual(await readFile(manifest), js);
  await rename(join(cwd, "models"), join(cwd, "before"));
  run("--unpack");
  for (const [f, b] of raw) assert.deepEqual(await readFile(join(cwd, "models", f)), b);
  await writeFile(join(data, "0123456789abcdef.bin"), "未登録");
  assert.throws(() => run("--unpack"), /不要な断片/);
  const old = [...legacy.keys()].filter(path => path.startsWith("public/data/"));
  for (const path of old) await copyFile(path, join(cwd, path));
  run(); run("--unpack");
  assert.equal((await readdir(data)).length, raw.size + old.length);
  await writeFile(join(data, names[0]), "破損");
  assert.throws(() => run("--unpack"), /断片が一致しません/);
  if (old.length) {
    await writeFile(join(cwd, old[0]), "破損");
    assert.throws(() => run(), /旧版のファイルが一致しません/);
    assert.throws(() => run("--unpack"), /旧版のファイルが一致しません/);
  }
});

test("_headers はパスに合う規則を結合し、! で外して再設定する", () => {
  const h = parseHeaders(`# コメント
/*
  X-Test: one
  X-Old: old
/data/*
  ! cache-control
  Cache-Control: immutable
  ! x-old
  x-test: :splat
/data/a.bin
  X-Test: last`);
  assert.deepEqual(h("/data/a.bin"), { "x-test": "one, a.bin, last", "cache-control": "immutable" });
  assert.equal(h("/data/aXbin")["x-test"], "one, aXbin");
  assert.equal(h("/")["cache-control"], "no-cache");
});

test("ローカル配信は分離ヘッダー、断片のキャッシュ、404 とパスの制限を守る", async t => {
  const s = await server();
  await new Promise(ok => s.listen(0, "127.0.0.1", ok)); t.after(() => s.close());
  const get = path => fetch("http://127.0.0.1:" + s.address().port + path, { method: "HEAD" });
  const page = await get("/");
  assert.equal(page.status, 200); assert.equal(page.headers.get("cache-control"), "public, max-age=0, must-revalidate, no-transform");
  assert.equal((await get("/app.js")).headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.match((await get("/none")).headers.get("cache-control"), /no-transform/);
  assert.equal(page.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(page.headers.get("cross-origin-embedder-policy"), "require-corp");
  const image = await get("/ogp.png");
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(image.headers.get("cross-origin-resource-policy"), "cross-origin");
  for (const [path, type] of [["/favicon.ico", "image/x-icon"], ["/apple-touch-icon.png", "image/png"]]) {
    const icon = await get(path);
    assert.equal(icon.status, 200); assert.equal(icon.headers.get("content-type"), type);
  }
  const intro = await get("/media/intro.mp4");
  assert.equal(intro.status, 200);
  assert.equal(intro.headers.get("content-type"), "video/mp4");
  assert.equal(intro.headers.get("cache-control"), "public, max-age=3600, must-revalidate");
  assert.ok(+intro.headers.get("content-length") > 0 && +intro.headers.get("content-length") <= 4_000_000);
  const thumb = await get("/media/intro.png");
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers.get("content-type"), "image/png");
  assert.equal(thumb.headers.get("cache-control"), "public, max-age=3600, must-revalidate");
  assert.ok(+thumb.headers.get("content-length") > 0 && +thumb.headers.get("content-length") <= 60_000);
  const part = await get("/data/" + (await readdir("public/data"))[0]);
  assert.equal(part.status, 200); assert.equal(part.headers.get("cache-control"), "public, max-age=31536000, immutable");
  const missing = await get("/..%2fpackage.json");
  assert.equal(missing.status, 404); assert.equal(+missing.headers.get("content-length"), (await readFile("public/404.html")).length);
  assert.equal((await get("/_headers")).status, 404);
});

test("配布用ソースに紹介動画とサムネイルを含めない", async () => {
  const data = await source();
  assert.ok(!data.includes("public/media/intro.mp4\0"));
  assert.ok(!data.includes("public/media/intro.png\0"));
});
