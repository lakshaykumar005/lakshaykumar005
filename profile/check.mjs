// Checks every card: well-formed SVG that a strict renderer (librsvg, via sharp) can draw,
// no scripts or outside files, alt text in README.md, and every README image exists.
// Also saves a PNG of each card's resting state to profile/data/check/ for a quick look.
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import sharp from 'sharp';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CARDS = join(HERE, 'cards');
const OUT = join(HERE, 'data', 'check');
await mkdir(OUT, { recursive: true });

const problems = [];
const files = (await readdir(CARDS)).filter((f) => f.endsWith('.svg')).sort();
for (const f of files) {
  const svg = await readFile(join(CARDS, f), 'utf8');
  if (!svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')) problems.push(`${f}: does not start with an <svg> root`);
  if (/<script|\son[a-z]+\s*=\s*["']|javascript:/i.test(svg)) problems.push(`${f}: contains script`);
  const refs = [...svg.matchAll(/(?:href|src)=["'](?!#|data:)([^"']+)/g)].map((m) => m[1]);
  if (refs.length) problems.push(`${f}: loads outside files: ${refs.join(', ')}`);
  if (/url\((?!#|data:)/.test(svg)) problems.push(`${f}: CSS url() to an outside file`);
  if (!/<title>[^<]+<\/title>/.test(svg)) problems.push(`${f}: no <title>`);
  if (svg.length > 1024 * 1024) problems.push(`${f}: ${(svg.length / 1024).toFixed(0)} KB is over 1 MB`);
  try {
    await sharp(Buffer.from(svg)).png().toFile(join(OUT, f.replace('.svg', '.png')));
  } catch (e) {
    problems.push(`${f}: invalid SVG (${e.message})`);
  }
}

const readme = await readFile(join(ROOT, 'README.md'), 'utf8');
for (const m of readme.matchAll(/(?:src|srcset)="([^"]+)"/g))
  if (!existsSync(join(ROOT, m[1].split('?')[0]))) problems.push(`README.md: missing ${m[1]}`);
for (const m of readme.matchAll(/<img [^>]*>/g)) if (!/alt="[^"]+"/.test(m[0])) problems.push(`README.md: <img> without alt`);

if (problems.length) {
  console.error(`check: ${problems.length} problem(s)\n- ` + problems.join('\n- '));
  process.exit(1);
}
console.log(`check: all ${files.length} SVGs valid; README images and alt text OK. PNGs in profile/data/check/`);
