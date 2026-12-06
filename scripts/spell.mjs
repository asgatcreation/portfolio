/**
 * Spell-checks the words a visitor actually reads.
 *
 * Source files are full of class names, identifiers and file paths, so checking them would
 * bury a real typo under hundreds of false alarms. This reads the built pages instead,
 * strips the markup, and checks the visible text — the same words that appear on screen.
 *
 * Words that are correct but not in a dictionary (names, Nigerian places, product and
 * library names) belong in project-words.txt, with a comment saying what they are. A typo
 * belongs in neither: fix the content.
 */
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = 'dist';
// Not under node_modules: cspell ignores that folder, and would find nothing to check.
const work = '.spellcheck';

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) files.push(p);
  }
};
walk(root);

const entities = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
};

/** Just the body copy: no scripts, no styles, no tags. */
function bodyText(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/(\r?\n\s*){2,}/g, '\n');
}

const ATTR_TEXT =
  /<meta\b[^>]*\b(?:name|property)\s*=\s*"(?:description|og:title|og:description|og:image:alt|twitter:title|twitter:description|twitter:image:alt)"[^>]*>/gi;

/**
 * Everything on a page that a person can end up reading: the body copy, plus the words that
 * never appear in it — the tab title, the description a search engine or a chat app prints
 * under the link, the alt text a screen reader says out loud, and button labels that are only
 * an icon on screen. A typo in those is just as public, and nothing else would ever catch it.
 */
function readableText(html) {
  const extras = [];
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (title) extras.push(title[1]);
  for (const tag of html.match(ATTR_TEXT) ?? []) {
    const content = tag.match(/\bcontent\s*=\s*"([^"]*)"/i);
    if (content) extras.push(content[1]);
  }
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const alt = tag.match(/\balt\s*=\s*"([^"]*)"/i);
    if (alt && alt[1].trim()) extras.push(alt[1]);
  }
  for (const m of html.matchAll(/\baria-label\s*=\s*"([^"]+)"/gi)) extras.push(m[1]);
  return (extras.join('\n') + '\n' + bodyText(html)).replace(
    /&([a-z#0-9]+);/gi,
    (x, n) => entities[n.toLowerCase()] ?? ' ',
  );
}

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const names = new Map();
for (const file of files) {
  const page =
    relative(root, file)
      .split(sep)
      .join('/')
      .replace(/\.html$/, '')
      .replace(/\/index$/, '') || 'home';
  const out = join(work, page.replace(/\//g, '__') + '.txt');
  writeFileSync(out, readableText(readFileSync(file, 'utf8')), 'utf8');
  names.set(out.split(sep).join('/'), page);
}

let output = '';
let failed = false;
try {
  execFileSync(
    process.execPath,
    [
      join('node_modules', 'cspell', 'bin.mjs'),
      'lint',
      '--no-progress',
      '--no-summary',
      '--config',
      'cspell.json',
      `${work.split(sep).join('/')}/**/*.txt`,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
} catch (e) {
  failed = true;
  output = `${e.stdout ?? ''}${e.stderr ?? ''}`;
}

if (!failed) {
  console.log(`✓ No spelling mistakes in ${files.length} pages: body text, titles, descriptions and alt text.`);
  process.exit(0);
}

// Turn the temp file names back into page names, and group by word so one typo repeated in
// the header is reported once rather than 23 times.
const byWord = new Map();
for (const line of output.split('\n')) {
  const m = line.match(/^(.*\.txt):\d+:\d+\s+-\s+Unknown word \((.+?)\)/);
  if (!m) continue;
  const page =
    names.get(
      m[1]
        .split(sep)
        .join('/')
        .replace(/^.*node_modules/, 'node_modules'),
    ) ?? m[1];
  if (!byWord.has(m[2])) byWord.set(m[2], new Set());
  byWord.get(m[2]).add(page);
}

if (!byWord.size) {
  console.error(output.trim() || 'cspell failed without reporting a word.');
  process.exit(1);
}

console.error(`✗ ${byWord.size} word(s) are not in any dictionary:\n`);
for (const [word, pages] of [...byWord].sort()) {
  const list = [...pages];
  console.error(
    `   ${word.padEnd(24)} ${list.slice(0, 4).join(', ')}${list.length > 4 ? ` +${list.length - 4} more` : ''}`,
  );
}
console.error('\n   Fix it if it is a typo. If it is a real name or term, add it to project-words.txt.');
process.exit(1);
