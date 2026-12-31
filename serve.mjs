// ローカル確認用の静的サーバー: node serve.mjs [ポート]
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = fileURLToPath(new URL("./public", import.meta.url));
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".mp4": "video/mp4", ".txt": "text/plain; charset=utf-8", ".gz": "application/gzip" };

export function parseHeaders(text) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("/")) {
      const pattern = line.split("*").map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.*)");
      rules.push({ pattern: new RegExp("^" + pattern + "$"), headers: [] });
    } else {
      const m = /^(!)\s*([\w-]+)$|^([\w-]+):\s*(.*)$/.exec(line);
      if (!m || !rules.length) throw new Error("_headers の書式が違います " + line);
      rules.at(-1).headers.push([(m[2] || m[3]).toLowerCase(), m[4]]);
    }
  }
  return path => {
    const out = new Map();
    for (const rule of rules) {
      const match = rule.pattern.exec(path);
      if (!match) continue;
      for (const [key, value] of rule.headers) {
        if (value === undefined) out.delete(key);
        else out.set(key, (out.has(key) ? out.get(key) + ", " : "") + value.replaceAll(":splat", () => match[1] || ""));
      }
    }
    if (!out.has("cache-control")) out.set("cache-control", "no-cache");
    return Object.fromEntries(out);
  };
}

async function file(path) {
  const inside = p => p === root || p.startsWith(root + sep);
  const local = join(root, path);
  if (!inside(local)) throw new Error();
  const p = await realpath(local);
  if (!inside(p) || p === join(root, "_headers")) throw new Error();
  const info = await stat(p);
  if (info.isDirectory()) return file(join(path, "index.html"));
  if (!info.isFile()) throw new Error();
  return { p, size: info.size };
}

export async function server() {
  const headers = parseHeaders(await readFile(join(root, "_headers"), "utf8"));
  return createServer(async (req, res) => {
    let path = "/", status = 200, target;
    try {
      path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      target = await file(path);
    } catch {
      status = 404;
      target = await file("404.html").catch(() => null);
    }
    if (!target) return res.writeHead(404, headers(path)).end("Not found");
    const { p, size } = target;
    res.writeHead(status, { "Content-Type": types[extname(p)] || "application/octet-stream", "Content-Length": size, ...headers(path) });
    req.method === "HEAD" ? res.end() : createReadStream(p).on("error", () => res.destroy()).pipe(res);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = +(process.argv[2] || 8080);
  (await server()).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
}
