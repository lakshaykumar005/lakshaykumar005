// Draws every profile card twice (light and dark) into profile/cards/ and writes README.md.
// Reads profile/config.json and, if present, profile/data/github.json (made by fetch.mjs).
// Without fetched data it uses sample data and labels the affected cards "Sample data".
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CARDS = join(HERE, 'cards');

const config = JSON.parse(await readFile(join(HERE, 'config.json'), 'utf8'));
const dataFile = join(HERE, 'data', 'github.json');
const fetched = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : null;
const SAMPLE = !fetched;

const FULL = 1280;
const HALF = 630;
const CH = 0.6; // JetBrains Mono advance width, in em

// ---------------------------------------------------------------- helpers

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const shortHash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 7);
const num = (n) => Number(n).toLocaleString('en-US');
const r2 = (n) => +n.toFixed(2);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function rng(seedText) {
  let a = parseInt(shortHash(seedText), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(a, b, t = 0.5) {
  const pa = a.match(/\w\w/g).map((h) => parseInt(h, 16));
  const pb = b.match(/\w\w/g).map((h) => parseInt(h, 16));
  return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function wrap(text, max, maxLines = Infinity) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (!line) line = word;
    else if ((line + ' ' + word).length <= max) line += ' ' + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length + 1 > max) last = last.slice(0, -1);
    kept[maxLines - 1] = last.replace(/[\s,.;:]+$/, '') + '…';
    return kept;
  }
  return lines;
}

const fit = (text, max) => (text.length <= max ? text : text.slice(0, max - 1).trimEnd() + '…');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => new Date(iso + 'T00:00:00Z');
const fmtDate = (iso, year = true) => {
  const d = day(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${year ? ', ' + d.getUTCFullYear() : ''}`;
};
const fmtRange = (a, b) => {
  if (!a) return 'no streak yet';
  const sameYear = day(a).getUTCFullYear() === day(b).getUTCFullYear();
  return a === b ? fmtDate(a) : `${fmtDate(a, !sameYear)} – ${fmtDate(b)}`;
};

// ---------------------------------------------------------------- theme

function theme(mode) {
  const t = config.theme[mode];
  const s = t.squares;
  return {
    ...t,
    mode,
    accent: s[4],
    // 7 shades of the accent, from faint to strong, for the photo and language grid
    ramp: [s[1], mix(s[1], s[2]), s[2], mix(s[2], s[3]), s[3], mix(s[3], s[4]), s[4]],
  };
}

function colorCss(t) {
  let css = `.c-text{fill:${t.text}}.c-muted{fill:${t.muted}}.c-acc{fill:${t.accent}}.c-hi{fill:${t.highlight}}.c-card{fill:${t.card}}`;
  t.squares.forEach((c, i) => (css += `.c-l${i}{fill:${c}}`));
  t.ramp.forEach((c, i) => (css += `.c-r${i}{fill:${c}}`));
  css += `.s-border{stroke:${t.border}}.s-muted{stroke:${t.muted}}.s-text{stroke:${t.text}}`;
  return css;
}

// ---------------------------------------------------------------- font

const FONT_DIR = join(ROOT, 'node_modules', '@fontsource', 'jetbrains-mono', 'files');
const fontSrc = {
  400: await readFile(join(FONT_DIR, 'jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(join(FONT_DIR, 'jetbrains-mono-latin-700-normal.woff2')),
};
const fontCache = new Map();

async function fontFaces(texts) {
  let css = '';
  for (const weight of [400, 700]) {
    const chars = [...texts[weight]].sort().join('');
    if (!chars) continue;
    const key = weight + chars;
    if (!fontCache.has(key)) {
      const buf = await subsetFont(fontSrc[weight], chars, { targetFormat: 'woff2' });
      fontCache.set(key, buf.toString('base64'));
    }
    css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${fontCache.get(key)}) format('woff2')}`;
  }
  return css;
}

// ---------------------------------------------------------------- animation kit
// Every animated element runs one loop of T seconds with no delay. Its own start time is
// baked into its keyframes (bucketed to 0.5%), so all parts of a card build, hold and clear
// on the same clock. The un-animated style of every element is the finished card, which is
// what shows with prefers-reduced-motion.

function makeKit(t, T) {
  const frames = new Map();
  const texts = { 400: new Set(), 700: new Set() };
  const pct = (sec) => Math.min(60, Math.round((sec / T) * 200) / 2);
  const clear = (s) => Math.round(Math.min(92, 85 + s * 0.12) * 2) / 2;

  const KF = {
    pop: (s) => {
      const c = clear(s);
      return `0%,${s}%{opacity:0;transform:scale(.3)}${s + 2.5}%{opacity:1;transform:scale(1.18)}${s + 4}%,${c}%{opacity:1;transform:scale(1)}${c + 3}%,100%{opacity:0;transform:scale(.3)}`;
    },
    fade: (s) => {
      const c = clear(s);
      return `0%,${s}%{opacity:0;transform:translateY(8px)}${s + 4}%,${c}%{opacity:1;transform:translateY(0)}${c + 3}%,100%{opacity:0;transform:translateY(0)}`;
    },
    drop: (s) => {
      const c = clear(s);
      return `0%,${s}%{opacity:0;transform:translateY(-90px);animation-timing-function:cubic-bezier(.55,0,1,.45)}${s + 3}%{opacity:1;transform:translateY(0)}${s + 4}%{transform:translateY(-4px)}${s + 5}%,${c}%{opacity:1;transform:translateY(0)}${c + 3}%,100%{opacity:0;transform:translateY(0)}`;
    },
    flip: (s) => {
      const c = clear(s);
      return `0%,${s}%{opacity:0;transform:scaleX(0)}${s + 0.5}%{opacity:1}${s + 3}%,${c}%{opacity:1;transform:scaleX(1)}${c + 3}%,100%{opacity:0;transform:scaleX(0)}`;
    },
    // name squares: appear faint with the graph, then light up
    name: (s1, s2) => {
      const c = clear(s1);
      const [f, full] = [t.squares[1], t.squares[4]];
      return `0%,${s1}%{opacity:0;transform:scale(.3);fill:${f}}${s1 + 2.5}%,${s2}%{opacity:1;transform:scale(1);fill:${f}}${s2 + 2}%{fill:${full};transform:scale(1.25)}${s2 + 4}%,${c}%{opacity:1;transform:scale(1);fill:${full}}${c + 3}%,100%{opacity:0;transform:scale(.3);fill:${full}}`;
    },
    // background squares: a random contribution graph that dims behind the name
    graph: (s1, s2, from, to) => {
      const c = clear(s1);
      const [a, b] = [t.squares[from], t.squares[to]];
      return `0%,${s1}%{opacity:0;transform:scale(.3);fill:${a}}${s1 + 2.5}%,${s2}%{opacity:1;transform:scale(1);fill:${a}}${s2 + 5}%,${c}%{opacity:1;transform:scale(1);fill:${b}}${c + 3}%,100%{opacity:0;transform:scale(.3);fill:${b}}`;
    },
    sweep: (s1, s2, dx) =>
      `0%,${s1}%{opacity:0;transform:translateX(0)}${s1 + 1}%{opacity:1}${s2 - 1}%{opacity:1}${s2}%,100%{opacity:0;transform:translateX(${dx}px)}`,
    type: (s1, s2, steps) => {
      const c = clear(s1);
      return `0%,${s1}%{transform:scaleX(1);animation-timing-function:steps(${steps},end)}${s2}%,${c}%{transform:scaleX(0)}${c + 3}%,100%{transform:scaleX(1)}`;
    },
    blink: (s) => {
      const c = clear(s);
      let out = `0%,${s}%{opacity:0}`;
      let on = true;
      for (let p = s + 0.5; p < c - 4; p += 4, on = !on) out += `${r2(p)}%{opacity:${on ? 1 : 0}}`;
      return out + `${c - 4}%,${c}%{opacity:1}${c + 1}%,100%{opacity:0}`;
    },
  };

  return {
    T,
    t,
    pct,
    // returns the class list for an element animated with keyframe `type` starting at `sec`
    a(type, ...args) {
      const name = type + '-' + args.join('-').replace(/\./g, '_');
      if (!frames.has(name)) frames.set(name, KF[type](...args));
      return `a ${name}`;
    },
    at(type, sec) {
      return this.a(type, pct(sec));
    },
    text(x, y, str, o = {}) {
      const { size = 16, weight = 400, fill = 'text', anchor, cls = '', attrs = '' } = o;
      for (const ch of String(str)) texts[weight].add(ch);
      return (
        `<text x="${r2(x)}" y="${r2(y)}" font-size="${size}"` +
        (weight === 700 ? ' font-weight="700"' : '') +
        (anchor ? ` text-anchor="${anchor}"` : '') +
        ` class="c-${fill}${cls ? ' ' + cls : ''}"${attrs}>${esc(str)}</text>`
      );
    },
    css() {
      let css = `.a{animation-duration:${T}s;animation-iteration-count:infinite;animation-timing-function:ease-out;animation-fill-mode:both;transform-box:fill-box;transform-origin:center}`;
      for (const [name, body] of frames) css += `.${name}{animation-name:${name}}@keyframes ${name}{${body}}`;
      return css;
    },
    texts,
  };
}

const rect = (x, y, w, h, rx, cls, extra = '') =>
  `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}"${rx ? ` rx="${rx}"` : ''} class="${cls}"${extra}/>`;

// terminal-style title bar shared by most cards: three squares and a path
function chrome(k, path, cmd = '') {
  let out = '';
  [2, 3, 4].forEach((lvl, i) => (out += rect(26 + i * 16, 24, 10, 10, 2, `${k.at('pop', 0.05 + i * 0.1)} c-l${lvl}`)));
  out += k.text(84, 34, path, { size: 15, weight: 700, cls: k.at('fade', 0.2) });
  if (cmd) out += k.text(84 + (path.length + 2) * 15 * CH, 34, cmd, { size: 15, fill: 'muted', cls: k.at('fade', 0.3) });
  return out;
}

function sampleTag(k, w) {
  const label = 'Sample data';
  const tw = label.length * 12 * CH + 20;
  return (
    rect(w - tw - 20, 18, tw, 24, 4, 'c-card s-border', ' stroke-dasharray="3 3"') +
    k.text(w - 20 - tw / 2, 34.5, label, { size: 12, fill: 'muted', anchor: 'middle' })
  );
}

// ---------------------------------------------------------------- icons

const iconsBySlug = new Map(Object.values(simpleIcons).filter((i) => i?.slug).map((i) => [i.slug, i]));
const LINE_ICONS = {
  linkedin:
    '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10.5V17M8 7.2v.1M12 17v-6.5M12 13.5a3 3 0 0 1 6 0V17"/>',
  email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5 12 13l8.5-6.5"/>',
  website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
};

// draws a logo of `size` px with its top-left corner at (x, y)
function icon(name, x, y, size, cls = 'c-text') {
  const si = iconsBySlug.get(name);
  const s = r2(size / 24);
  if (si) return `<path transform="translate(${r2(x)} ${r2(y)}) scale(${s})" d="${si.path}" class="${cls}"/>`;
  const strokeCls = cls.replace(/\bc-/, 's-');
  return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${s})" fill="none" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" class="${strokeCls}">${LINE_ICONS[name] ?? LINE_ICONS.code}</g>`;
}

// ---------------------------------------------------------------- 5x7 pixel font

const GLYPHS = {
  A: '.###.#...##...#######...##...##...#', B: '####.#...##...#####.#...##...#####.',
  C: '.###.#...##....#....#....#...#.###.', D: '####.#...##...##...##...##...#####.',
  E: '######....#....####.#....#....#####', F: '######....#....####.#....#....#....',
  G: '.###.#...##....#.####...##...#.####', H: '#...##...##...#######...##...##...#',
  I: '.###...#....#....#....#....#...###.', J: '..###...#....#....#....#.#..#..##..',
  K: '#...##..#.#.#..##...#.#..#..#.#...#', L: '#....#....#....#....#....#....#####',
  M: '#...###.###.#.##.#.##...##...##...#', N: '#...##...###..##.#.##..###...##...#',
  O: '.###.#...##...##...##...##...#.###.', P: '####.#...##...#####.#....#....#....',
  Q: '.###.#...##...##...##.#.##..#..##.#', R: '####.#...##...#####.#.#..#..#.#...#',
  S: '.#####....#.....###.....#....#####.', T: '#####..#....#....#....#....#....#..',
  U: '#...##...##...##...##...##...#.###.', V: '#...##...##...##...##...#.#.#...#..',
  W: '#...##...##...##.#.##.#.##.#.#.#.#.', X: '#...##...#.#.#...#...#.#.#...##...#',
  Y: '#...##...#.#.#...#....#....#....#..', Z: '#####....#...#...#...#...#....#####',
  0: '.###.#...##..###.#.###..##...#.###.', 1: '..#...##....#....#....#....#...###.',
  2: '.###.#...#....#...#...#...#...#####', 3: '####.....#....#.###.....#....#####.',
  4: '...#...##..#.#.#..#.#####...#....#.', 5: '######....####.....#....##...#.###.',
  6: '.###.#....#....####.#...##...#.###.', 7: '#####....#...#...#...#....#....#...',
  8: '.###.#...##...#.###.#...##...#.###.', 9: '.###.#...##...#.####....#....#.###.',
  '-': '...............#####...............', '.': '..........................##...##..',
  '!': '..#....#....#....#....#.........#..', ' ': '...................................',
};

function nameCells(name, col0, row0) {
  const cells = new Set();
  [...name.toUpperCase()].slice(0, 8).forEach((ch, i) => {
    const g = GLYPHS[ch] ?? GLYPHS[' '];
    for (let p = 0; p < 35; p++) if (g[p] === '#') cells.add(`${col0 + i * 6 + (p % 5)},${row0 + Math.floor(p / 5)}`);
  });
  return cells;
}

// ---------------------------------------------------------------- photo

async function loadFace(n = 40) {
  const { file, crop } = config.photo ?? {};
  const path = file && join(HERE, file);
  if (!path || !existsSync(path)) return null;
  // the whole photo, fitted inside the grid (optional "crop": { x, y, size } in config zooms in)
  let img = sharp(path);
  if (crop) img = img.extract({ left: crop.x, top: crop.y, width: crop.size, height: crop.size });
  const { data: px } = await img
    .resize(n, n, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const cells = [];
  for (let i = 0; i < n * n; i++) {
    const [r, g, b, a] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]];
    cells.push(a < 128 ? null : { i, lum: 0.2126 * r + 0.7152 * g + 0.0722 * b });
  }
  // equalise: split the face pixels into 7 equal groups from darkest (0) to brightest (6)
  const face = cells.filter(Boolean).sort((p, q) => p.lum - q.lum);
  const out = new Array(n * n).fill(-1);
  face.forEach((p, rank) => (out[p.i] = Math.floor((rank * 7) / face.length)));
  return out;
}

const faceShades = await loadFace();

// ---------------------------------------------------------------- data

function sampleData() {
  const rand = rng('sample:' + config.username);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 364 - start.getUTCDay());
  const weeks = [];
  let total = 0;
  for (let d = new Date(start); d <= today; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() === 0) weeks.push([]);
    const busy = rand() < 0.62;
    const count = busy ? 1 + Math.floor(rand() ** 2 * 14) : 0;
    total += count;
    weeks.at(-1).push({ date: d.toISOString().slice(0, 10), count });
  }
  return {
    sample: true,
    totals: { contributions: 1960, commits: 842, pullRequests: 37, issues: 12, stars: 48, repos: 24, followers: 7 },
    languages: { TypeScript: 52, JavaScript: 16, CSS: 9, HTML: 7, Python: 6, Dart: 4 },
    year: { total, weeks },
    days: weeks.flat(),
  };
}

const data = fetched ?? sampleData();

// GitHub-style levels from the quartiles of the non-zero days
function withLevels(days) {
  const counts = days.map((d) => d.count).filter((c) => c > 0).sort((a, b) => a - b);
  const q = (p) => counts[Math.min(counts.length - 1, Math.floor(p * counts.length))] ?? 0;
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
  return days.map((d) => ({ ...d, level: d.count === 0 ? 0 : d.count <= q1 ? 1 : d.count <= q2 ? 2 : d.count <= q3 ? 3 : 4 }));
}

function streaks() {
  const year = withLevels(data.year.weeks.flat());
  let longest = { len: 0, from: null, to: null };
  let run = 0;
  let runFrom = null;
  for (const d of year) {
    if (d.count > 0) {
      if (run === 0) runFrom = d.date;
      run++;
      if (run > longest.len) longest = { len: run, from: runFrom, to: d.date };
    } else run = 0;
  }
  // current streak: count back from today; today may still be empty without breaking it
  const all = (data.days?.length ? data.days : year).slice().sort((a, b) => a.date.localeCompare(b.date));
  let i = all.length - 1;
  if (i >= 0 && all[i].count === 0) i--;
  let current = { len: 0, from: null, to: null };
  if (i >= 0 && all[i].count > 0) {
    current.to = all[i].date;
    while (i >= 0 && all[i].count > 0) (current.from = all[i].date), current.len++, i--;
  }
  return { year, longest, current };
}

function languageShares(max = 6) {
  const hidden = new Set(config.hideLanguages ?? []);
  const entries = Object.entries(data.languages ?? {}).filter(([n, v]) => v > 0 && !hidden.has(n)).sort((a, b) => b[1] - a[1]);
  const sum = entries.reduce((s, [, v]) => s + v, 0);
  if (!sum) return [];
  let list = entries.map(([name, v]) => ({ name, v }));
  if (list.length > max) {
    const rest = list.slice(max - 1).reduce((s, e) => s + e.v, 0);
    list = [...list.slice(0, max - 1), { name: 'Other', v: rest }];
  }
  // largest remainder, so the squares add up to exactly 100
  const raw = list.map((e) => (e.v / sum) * 100);
  const pct = raw.map(Math.floor);
  let left = 100 - pct.reduce((s, p) => s + p, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => left-- > 0 && pct[i]++);
  return list.map((e, i) => ({ name: e.name, pct: pct[i] })).filter((e) => e.pct > 0);
}

// ---------------------------------------------------------------- cards

const cards = [];
const add = (c) => (cards.push(c), c);

// 1. header
add({
  file: 'header',
  w: FULL,
  h: 420,
  T: 13,
  alt: `${config.name}: ${config.role}, ${config.location}`,
  draw(k, t) {
    let out = '';
    const rand = rng('header:' + config.username);
    // photo: 40x40 squares, darkest pixels strongest in light mode, brightest strongest in dark mode
    const N = 40, P = 8.5, S = 7, fx = 44, fy = 40;
    for (let i = 0; i < N * N; i++) {
      const x = i % N, y = Math.floor(i / N);
      const q = faceShades ? faceShades[i] : -1;
      const shade = q < 0 ? 'c-l0' : `c-r${t.mode === 'light' ? 6 - q : q}`;
      const d = 0.15 + (Math.hypot(x - 19.5, y - 19.5) / 27.6) * 2.1 + rand() * 0.12;
      out += rect(fx + x * P, fy + y * P, S, S, 1.6, `${k.at('pop', d)} ${shade}`);
    }
    // name: a random contribution graph whose name squares light up from left to right
    const COLS = 53, ROWS = 9, GP = 15, GS = 12, gx = 446, gy = 46;
    const cells = nameCells(config.name, 2, 1);
    let clip = '';
    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < ROWS; r++) {
        const x = gx + c * GP, y = gy + r * GP;
        const s1 = k.pct(0.3 + c * 0.028 + r * 0.012);
        const s2 = k.pct(2.3 + c * 0.034);
        if (cells.has(`${c},${r}`)) {
          out += rect(x, y, GS, GS, 2.5, `${k.a('name', s1, s2)} c-l4`);
          clip += rect(x, y, GS, GS, 2.5, '');
        } else {
          const v = rand();
          const from = v < 0.42 ? 0 : v < 0.72 ? 1 : v < 0.9 ? 2 : 3;
          const to = rand() < 0.08 ? 1 : 0;
          out += rect(x, y, GS, GS, 2.5, `${k.a('graph', s1, s2, from, to)} c-l${to}`);
        }
      }
    }
    const gw = COLS * GP, gh = ROWS * GP;
    out += `<defs><clipPath id="name-clip">${clip}</clipPath><linearGradient id="sweep"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>`;
    out += `<g clip-path="url(#name-clip)"><rect x="${gx - 200}" y="${gy}" width="200" height="${gh}" fill="url(#sweep)" opacity="0" class="${k.a('sweep', k.pct(4.2), k.pct(6.2), gw + 200)}"/></g>`;
    // role and location
    const lines = wrap(config.role, Math.floor(gw / (24 * CH)), 2);
    lines.forEach((l, i) => (out += k.text(gx, 236 + i * 34, l, { size: 24, cls: k.at('fade', 1.2 + i * 0.25) })));
    const ly = 236 + lines.length * 34 + 22;
    out += rect(gx, ly - 13, 13, 13, 2.5, `${k.at('pop', 1.8)} c-l3`);
    out += k.text(gx + 24, ly, config.location, { size: 18, fill: 'muted', cls: k.at('fade', 1.85) });
    out += rect(gx, ly + 24, 13, 13, 2.5, `${k.at('pop', 2.05)} c-l2`);
    out += k.text(gx + 24, ly + 37, `github.com/${config.username}`, { size: 18, fill: 'muted', cls: k.at('fade', 2.1) });
    return out;
  },
});

// 2. about: git log --graph
add({
  file: 'about',
  w: FULL,
  h: 92 + config.about.length * 64,
  alt: 'About me as a git log: ' + config.about.map((c) => `${c.message} (${c.date})`).join('; '),
  draw(k) {
    let out = chrome(k, '~/about', 'git log --graph --oneline');
    const x0 = 52, top = 92, rowH = 64, size = 20, cw = size * CH;
    config.about.forEach((c, i) => {
      const y = top + i * rowH;
      const at = 0.35 + i * 0.7;
      // branch line drawn down to the next commit, one square at a time
      if (i < config.about.length - 1) {
        for (let j = 0, yy = y + 16; yy + 6 <= y + rowH - 12; j++, yy += 10)
          out += rect(x0 - 3, yy, 6, 6, 1, `${k.at('pop', at + 0.15 + j * 0.09)} c-l2`);
      }
      out += rect(x0 - 8, y - 8, 16, 16, 3, `${k.at('pop', at)} ${i === 0 ? 'c-acc' : 'c-l3'}`);
      const hash = shortHash(c.message);
      const ref = i === 0 ? '(HEAD -> main)' : '';
      const dateX = FULL - 40;
      let x = 88;
      const ty = y + 7;
      out += k.text(x, ty, hash, { size, weight: 700, fill: 'acc', cls: k.at('fade', at + 0.05) });
      x += (hash.length + 1) * cw;
      if (ref) {
        out += k.text(x, ty, ref, { size, weight: 700, fill: 'acc', cls: k.at('fade', at + 0.1) });
        x += (ref.length + 1) * cw;
      }
      const max = Math.floor((dateX - c.date.length * 18 * CH - 32 - x) / cw);
      out += k.text(x, ty, fit(c.message, max), { size, cls: k.at('fade', at + 0.15) });
      out += k.text(dateX, ty, c.date, { size: 18, fill: 'muted', anchor: 'end', cls: k.at('fade', at + 0.2) });
    });
    return out;
  },
});

// 3. stack
const PER_ROW = 8, TILE = 136, GAP = 16;
add({
  file: 'stack',
  w: FULL,
  h: 80 + Math.ceil(config.stack.length / PER_ROW) * (TILE + GAP) - GAP + 36,
  alt: 'Tech stack: ' + config.stack.map((s) => s.name).join(', '),
  draw(k) {
    let out = chrome(k, '~/stack', 'ls ./tools');
    config.stack.slice(0, 16).forEach((s, i) => {
      const x = 40 + (i % PER_ROW) * (TILE + GAP), y = 76 + Math.floor(i / PER_ROW) * (TILE + GAP);
      out += `<g transform="translate(${x} ${y})"><g class="${k.at('flip', 0.3 + i * 0.13)}">`;
      out += rect(0, 0, TILE, TILE, 10, 'c-card s-border', ' stroke-width="1.5"');
      out += rect(10, 10, 6, 6, 1, 'c-l2');
      out += icon(s.icon, (TILE - 48) / 2, 26, 48);
      out += k.text(TILE / 2, 110, fit(s.name, 12), { size: 15, anchor: 'middle' });
      out += `</g></g>`;
    });
    return out;
  },
});

// 4. stats: towers on a log scale
add({
  file: 'stats',
  w: HALF,
  h: 380,
  usesData: true,
  alt: (() => {
    const s = data.totals;
    return `GitHub stats${SAMPLE ? ' (sample data)' : ''}: ${num(s.contributions ?? s.commits)} contributions, ${num(s.pullRequests)} pull requests, ${num(s.issues)} issues, ${num(s.stars)} stars, ${num(s.repos)} public repos`;
  })(),
  draw(k) {
    let out = chrome(k, '~/stats');
    const s = data.totals;
    const items = [
      s.contributions != null ? ['contributions', s.contributions] : ['commits', s.commits],
      ['PRs', s.pullRequests],
      ['issues', s.issues],
      ['stars', s.stars],
      ['repos', s.repos],
    ];
    const MAXB = 10, P = 17, S = 15, base = 304;
    const top = Math.max(...items.map(([, v]) => v), 1);
    items.forEach(([label, v], i) => {
      const cx = 40 + 55 + i * 110;
      const blocks = v > 0 ? Math.max(1, Math.round((Math.log10(v + 1) / Math.log10(top + 1)) * MAXB)) : 0;
      const t0 = 0.3 + i * 0.35;
      for (let b = 0; b < blocks; b++) {
        const lvl = Math.max(2, 4 - Math.floor(b / 4));
        for (let col = 0; col < 3; col++)
          out += rect(cx - 25 + col * P, base - (b + 1) * P, S, S, 2.5, `${k.at('drop', t0 + b * 0.1 + col * 0.03)} c-l${lvl}`);
      }
      const ty = base - Math.max(blocks, 0) * P - 12;
      out += k.text(cx, ty, v >= 10000 ? (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : num(v), {
        size: 22,
        weight: 700,
        anchor: 'middle',
        cls: k.at('fade', t0 + blocks * 0.1 + 0.15),
      });
      out += rect(cx - 25, base + 6, 49, 2, 0, 'c-l1');
      out += k.text(cx, base + 30, label, { size: 15, fill: 'muted', anchor: 'middle', cls: k.at('fade', t0) });
    });
    out += k.text(40, 362, 'log scale, all time', { size: 12, fill: 'muted', cls: k.at('fade', 2.2) });
    return out;
  },
});

// 5. languages: 10x10, one square per percent
add({
  file: 'languages',
  w: HALF,
  h: 380,
  usesData: true,
  alt:
    `Languages by bytes across public repos${SAMPLE ? ' (sample data)' : ''}: ` +
    languageShares().map((l) => `${l.name} ${l.pct}%`).join(', '),
  draw(k, t) {
    let out = chrome(k, '~/languages');
    const langs = languageShares();
    const n = langs.length;
    const shades = langs.map((_, i) => (n === 1 ? 6 : Math.round(6 - (i * 5) / (n - 1))));
    const P = 23, S = 20, gx = 40, gy = 82;
    let sq = 0;
    langs.forEach((l, li) => {
      for (let j = 0; j < l.pct; j++, sq++) {
        const x = gx + (sq % 10) * P, y = gy + Math.floor(sq / 10) * P;
        out += rect(x, y, S, S, 3, `${k.at('pop', 0.3 + sq * 0.026)} c-r${shades[li]}`);
      }
    });
    for (; sq < 100; sq++) out += rect(gx + (sq % 10) * P, gy + Math.floor(sq / 10) * P, S, S, 3, 'c-l0');
    const lx = 310;
    langs.forEach((l, i) => {
      const y = 96 + i * 34;
      const at = 0.4 + i * 0.3;
      out += rect(lx, y - 13, 15, 15, 3, `${k.at('pop', at)} c-r${shades[i]}`);
      out += k.text(lx + 26, y, fit(l.name, 14), { size: 16, cls: k.at('fade', at + 0.05) });
      out += k.text(HALF - 40, y, `${l.pct}%`, { size: 16, weight: 700, anchor: 'end', cls: k.at('fade', at + 0.1) });
    });
    out += k.text(40, 362, 'by bytes, public repos, 1 square = 1%', { size: 12, fill: 'muted', cls: k.at('fade', 2.2) });
    return out;
  },
});

// 6. streak: the year graph with the longest streak lighting up
add({
  file: 'streak',
  w: FULL,
  h: 300,
  usesData: true,
  alt: (() => {
    const { longest, current } = streaks();
    return `Contributions in the past year${SAMPLE ? ' (sample data)' : ''}: ${num(data.year.total)} total, current streak ${current.len} days, longest streak ${longest.len} days (${fmtRange(longest.from, longest.to)})`;
  })(),
  draw(k) {
    let out = chrome(k, '~/contributions', 'past year');
    const { year, longest, current } = streaks();
    const P = 15, S = 12, gx = 40, gy = 104;
    const first = day(year[0].date);
    const weekOf = (iso) => Math.floor((day(iso) - first + first.getUTCDay() * 864e5) / (7 * 864e5));
    const pos = new Map();
    let lastMonth = -1;
    for (const d of year) {
      const w = weekOf(d.date), dow = day(d.date).getUTCDay();
      const x = gx + w * P, y = gy + dow * P;
      pos.set(d.date, [x, y]);
      out += rect(x, y, S, S, 2.5, `${k.at('pop', 0.2 + w * 0.026 + dow * 0.01)} c-l${d.level}`);
      const m = day(d.date).getUTCMonth();
      if (m !== lastMonth && dow === 0 && w < 51) {
        out += k.text(x, gy - 10, MONTHS[m], { size: 12, fill: 'muted', cls: k.at('fade', 0.3 + w * 0.026) });
        lastMonth = m;
      }
    }
    // longest streak, one day at a time
    if (longest.len) {
      const days = year.filter((d) => d.date >= longest.from && d.date <= longest.to);
      const step = Math.min(0.16, 3 / days.length);
      days.forEach((d, i) => {
        const [x, y] = pos.get(d.date);
        out += rect(x, y, S, S, 2.5, `${k.at('pop', 1.9 + i * step)} c-hi`);
      });
    }
    // legend
    const ly = gy + 7 * P + 26;
    out += k.text(gx, ly + 10, 'Less', { size: 12, fill: 'muted' });
    for (let i = 0; i < 5; i++) out += rect(gx + 40 + i * P, ly, S, S, 2.5, `c-l${i}`);
    out += k.text(gx + 40 + 5 * P + 6, ly + 10, 'More', { size: 12, fill: 'muted' });
    out += rect(gx + 160, ly, S, S, 2.5, 'c-hi');
    out += k.text(gx + 160 + S + 8, ly + 10, 'longest streak', { size: 12, fill: 'muted' });
    // numbers
    const rx = 862;
    const rows = [
      [num(data.year.total), 'contributions', fmtRange(year[0].date, year.at(-1).date)],
      [`${current.len} day${current.len === 1 ? '' : 's'}`, 'current streak', fmtRange(current.from, current.to)],
      [`${longest.len} day${longest.len === 1 ? '' : 's'}`, 'longest streak', fmtRange(longest.from, longest.to)],
    ];
    rows.forEach(([v, label, dates], i) => {
      const y = 92 + i * 66;
      const at = 0.8 + i * 0.35;
      out += rect(rx, y, 4, 46, 0, `${k.at('pop', at)} ${i === 2 ? 'c-hi' : 'c-l3'}`);
      out += k.text(rx + 18, y + 28, v, { size: 28, weight: 700, cls: k.at('fade', at + 0.05) });
      out += k.text(rx + 172, y + 18, label, { size: 16, cls: k.at('fade', at + 0.1) });
      out += k.text(rx + 172, y + 40, dates, { size: 13, fill: 'muted', cls: k.at('fade', at + 0.15) });
    });
    return out;
  },
});

// 7. projects: heading plus one card per repo
add({
  file: 'projects',
  w: FULL,
  h: 130,
  alt: `Projects: ${config.projects.map((p) => p.name).join(', ')}`,
  draw(k) {
    let out = chrome(k, '~/projects', 'ls --pinned');
    out += k.text(40, 96, 'Projects', { size: 34, weight: 700, cls: k.at('fade', 0.4) });
    out += k.text(40 + 9 * 34 * CH + 8, 96, `${config.projects.length} projects, click a card to open it`, {
      size: 16,
      fill: 'muted',
      cls: k.at('fade', 0.6),
    });
    const rand = rng('projects:' + config.username);
    for (let c = 0; c < 22; c++)
      for (let r = 0; r < 4; r++) {
        const v = rand();
        const lvl = v < 0.35 ? 0 : v < 0.6 ? 1 : v < 0.8 ? 2 : v < 0.93 ? 3 : 4;
        out += rect(FULL - 40 - 22 * 15 + c * 15 + 3, 50 + r * 15, 12, 12, 2.5, `${k.at('pop', 0.3 + c * 0.05 + r * 0.02)} c-l${lvl}`);
      }
    return out;
  },
});

config.projects.slice(0, 4).forEach((p, pi) =>
  add({
    file: `project-${pi + 1}`,
    w: HALF,
    h: 220,
    href: p.url,
    alt: `${p.name}${p.status ? ` (${p.status})` : ''}: ${p.description} (${p.language}; ${p.tags.join(', ')})`,
    draw(k) {
      let out = '';
      const rand = rng('project:' + p.name);
      for (let c = 0; c < 6; c++)
        for (let r = 0; r < 2; r++)
          out += rect(HALF - 40 - 6 * 14 + c * 14 + 2, 30 + r * 14, 11, 11, 2, `${k.at('pop', 0.2 + c * 0.07 + r * 0.03)} c-l${1 + Math.floor(rand() * 4)}`);
      out += rect(40, 40, 14, 14, 3, `${k.at('pop', 0.3)} c-acc`);
      out += k.text(64, 53, fit(p.name, 28), { size: 24, weight: 700, cls: k.at('fade', 0.35) });
      if (p.status) {
        // optional label beside the name, e.g. "yet to be published"
        const sx = 64 + fit(p.name, 28).length * 24 * CH + 14, sw = p.status.length * 12 * CH + 18;
        out += `<g class="${k.at('fade', 0.5)}">`;
        out += rect(sx, 34, sw, 24, 4, 'c-card s-border', ' stroke-dasharray="3 3" stroke-width="1.5"');
        out += k.text(sx + sw / 2, 50.5, p.status, { size: 12, fill: 'muted', anchor: 'middle' });
        out += '</g>';
      }
      wrap(p.description, Math.floor((HALF - 80) / (16 * CH)), 3).forEach(
        (l, i) => (out += k.text(40, 94 + i * 24, l, { size: 16, fill: 'muted', cls: k.at('fade', 0.55 + i * 0.12) })),
      );
      const by = 186;
      out += rect(40, by - 12, 13, 13, 2.5, `${k.at('pop', 0.9)} c-l3`);
      out += k.text(62, by, p.language, { size: 15, cls: k.at('fade', 0.95) });
      let x = 62 + p.language.length * 15 * CH + 22;
      p.tags.slice(0, 3).forEach((tag, i) => {
        const tw = tag.length * 13 * CH + 18;
        if (x + tw > HALF - 30) return;
        out += `<g class="${k.at('fade', 1.05 + i * 0.12)}">`;
        out += rect(x, by - 18, tw, 26, 4, 'c-card s-border', ' stroke-width="1.5"');
        out += k.text(x + tw / 2, by, tag, { size: 13, fill: 'muted', anchor: 'middle' });
        out += '</g>';
        x += tw + 10;
      });
      return out;
    },
  }),
);

// 8. links
config.links.slice(0, 4).forEach((l) =>
  add({
    file: `link-${slug(l.label)}`,
    w: 300,
    h: 90,
    href: l.url,
    alt: l.label,
    draw(k) {
      let out = `<g class="${k.at('pop', 0.3)}">${icon(l.icon, 26, 25, 32)}</g>`;
      out += k.text(76, 52, fit(l.label, 10), { size: 22, weight: 700, cls: k.at('fade', 0.5) });
      for (let i = 0; i < 10; i++) out += rect(76 + i * 11, 64, 8, 8, 1.5, `${k.at('pop', 0.6 + i * 0.07)} c-l${Math.min(4, 1 + Math.floor(i / 2.5))}`);
      out += `<path d="M262 50 274 38M265 38h9v9" fill="none" stroke-width="2.2" stroke-linecap="round" class="s-muted ${k.at('fade', 1.2)}"/>`;
      return out;
    },
  }),
);

// 9. footer
add({
  file: 'footer',
  w: FULL,
  h: 210,
  alt: 'git push origin main. Everything up-to-date.',
  draw(k, t) {
    let out = '';
    const cmd = 'git push origin main';
    out += k.text(40, 62, '$', { size: 22, weight: 700, fill: 'acc' });
    out += k.text(66, 62, cmd, { size: 22, weight: 700 });
    const cw = cmd.length * 22 * CH + 6;
    // a card-coloured cover that slides off the command, one character at a time
    out += `<rect x="64" y="40" width="${r2(cw)}" height="30" fill="${t.card}" class="${k.a('type', k.pct(0.3), k.pct(1.7), cmd.length)}" style="transform:scaleX(0);transform-origin:right"/>`;
    out += k.text(40, 112, 'Writing objects:', { size: 18, fill: 'muted', cls: k.at('fade', 1.9) });
    const bx = 40 + 17 * 18 * CH + 8, n = 40;
    for (let i = 0; i < n; i++)
      out += rect(bx + i * 17, 98, 13, 13, 2.5, `${k.at('pop', 2.1 + i * 0.045)} c-l${i < n - 1 ? 3 : 4}`);
    out += k.text(bx + n * 17 + 14, 112, '100%, done.', { size: 18, fill: 'muted', cls: k.at('fade', 4.0) });
    out += k.text(40, 162, 'Everything up-to-date', { size: 22, weight: 700, fill: 'acc', cls: k.at('fade', 4.4) });
    out += rect(40 + 21 * 22 * CH + 12, 145, 13, 20, 1, `${k.a('blink', k.pct(4.6))} c-acc`);
    return out;
  },
});

// ---------------------------------------------------------------- render

async function renderCard(card, mode) {
  const t = theme(mode);
  const k = makeKit(t, card.T ?? 12);
  let body = await card.draw(k, t);
  if (card.usesData && SAMPLE) body += sampleTag(k, card.w);
  const css =
    (await fontFaces(k.texts)) +
    `text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}` +
    colorCss(t) +
    k.css() +
    `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${card.w}" height="${card.h}" viewBox="0 0 ${card.w} ${card.h}" role="img" aria-label="${esc(card.alt)}">` +
    `<title>${esc(card.alt)}</title><style>${css}</style>` +
    `<rect x=".75" y=".75" width="${card.w - 1.5}" height="${card.h - 1.5}" rx="${card.w > 400 ? 18 : 14}" fill="${t.card}" stroke="${t.border}" stroke-width="1.5"/>` +
    body +
    `</svg>\n`
  );
}

await mkdir(CARDS, { recursive: true });
for (const f of await readdir(CARDS)) if (f.endsWith('.svg')) await rm(join(CARDS, f));
let bytes = 0;
const versions = new Map(); // short content hash per card file, used to bust image caches
for (const card of cards) {
  for (const mode of ['light', 'dark']) {
    const svg = await renderCard(card, mode);
    bytes += svg.length;
    versions.set(`${card.file}-${mode}`, shortHash(svg));
    await writeFile(join(CARDS, `${card.file}-${mode}.svg`), svg);
  }
}

// ---------------------------------------------------------------- README

function picture(card, width) {
  // ?v= changes whenever the card changes, so GitHub and browsers never show a stale copy
  const src = (m) => `profile/cards/${card.file}-${m}.svg?v=${versions.get(`${card.file}-${m}`)}`;
  const pic =
    `<picture><source media="(prefers-color-scheme: dark)" srcset="${src('dark')}">` +
    `<img src="${src('light')}" width="${width}" alt="${esc(card.alt)}"></picture>`;
  return card.href ? `<a href="${esc(card.href)}">${pic}</a>` : pic;
}

const byFile = (f) => cards.find((c) => c.file === f);
const projectCards = cards.filter((c) => c.file.startsWith('project-'));
const linkCards = cards.filter((c) => c.file.startsWith('link-'));
const pairs = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += 2) out.push(list.slice(i, i + 2));
  return out;
};

const readme = [
  '<!-- Generated by profile/render.mjs from profile/config.json. Edit the config, not this file. -->',
  '',
  `<p align="center">${picture(byFile('header'), '100%')}</p>`,
  `<p align="center">${picture(byFile('about'), '100%')}</p>`,
  `<p align="center">${picture(byFile('stack'), '100%')}</p>`,
  `<p align="center">\n  ${picture(byFile('stats'), '49%')}\n  ${picture(byFile('languages'), '49%')}\n</p>`,
  `<p align="center">${picture(byFile('streak'), '100%')}</p>`,
  `<p align="center">${picture(byFile('projects'), '100%')}</p>`,
  ...pairs(projectCards).map((row) => `<p align="center">\n${row.map((c) => '  ' + picture(c, '49%')).join('\n')}\n</p>`),
  `<p align="center">\n${linkCards.map((c) => '  ' + picture(c, '23%')).join('\n')}\n</p>`,
  `<p align="center">${picture(byFile('footer'), '100%')}</p>`,
  '',
].join('\n\n');
await writeFile(join(ROOT, 'README.md'), readme);

console.log(
  `render: ${cards.length * 2} cards (${(bytes / 1024).toFixed(0)} KB) in profile/cards/, README.md written` +
    (SAMPLE ? ' — using SAMPLE data (run fetch.mjs with GITHUB_TOKEN for real numbers)' : ''),
);
