import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const ROOT = process.cwd();
const MIME = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".mjs":"text/javascript", ".css":"text/css", ".json":"application/json", ".pptx":"text/css", ".bin":"text/css", ".png":"image/png", ".jpeg":"image/jpeg", ".jpg":"image/jpeg" };
createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const p = join(ROOT, normalize(url));
    const data = await readFile(p);
    const ct = MIME[extname(p)] || "text/plain";
    res.writeHead(200, { "content-type": ct, "content-length": data.length, "cache-control":"no-store" });
    res.end(data);
  } catch (e) { res.writeHead(404, {"content-type":"text/plain"}); res.end("404 " + req.url); }
}).listen(8755, () => console.log("listening 8755"));
