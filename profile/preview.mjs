// Local preview: README.md side by side in light and dark, at GitHub's README width.
// Usage: node profile/preview.mjs [port]   then open http://localhost:4173
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html; charset=utf-8' };

async function page() {
  const readme = (await readFile(join(ROOT, 'README.md'), 'utf8')).replace(/<!--[\s\S]*?-->/g, '');
  // Each column forces one mode: drop <source> and point <img> at that mode's card.
  const forMode = (mode) =>
    readme.replace(/<source[^>]*>/g, '').replace(/-light\.svg\?v=\w+/g, `-${mode}.svg`).replace(/src="profile/g, `src="/profile`);
  const col = (mode, bg, fg, border) => `
    <section style="background:${bg};color:${fg}">
      <h2>${mode}</h2>
      <div class="box" style="border-color:${border}">${forMode(mode)}</div>
    </section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Profile preview</title>
<style>
  body{margin:0;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;flex-wrap:wrap}
  section{flex:1 0 auto;padding:24px;min-width:900px;box-sizing:border-box}
  h2{margin:0 0 12px;font-size:13px;text-transform:uppercase;letter-spacing:.08em;opacity:.6}
  .box{width:830px;margin:0 auto;padding:24px;border:1px solid;border-radius:6px}
  .box p{margin:0 0 16px}
  .box img{max-width:100%;vertical-align:middle}
  .box a{text-decoration:none}
</style></head><body>
${col('light', '#ffffff', '#1f2328', '#d1d9e0')}
${col('dark', '#0d1117', '#f0f6fc', '#3d444d')}
</body></html>`;
}

createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/') {
      res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' });
      return res.end(await page());
    }
    const file = normalize(join(ROOT, url));
    if (!file.startsWith(join(ROOT, 'profile'))) throw new Error('outside profile/');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(PORT, () => console.log(`preview: http://localhost:${PORT}`));
