/**
 * Checks every link in the built site.
 *
 * `npm run links` checks the ones that can be checked offline: every internal page, image,
 * stylesheet, script and PDF the HTML points at, and every `#anchor` that points inside the
 * same page. A broken one fails the build, because a portfolio that links to a missing page
 * is worse than one that does not link at all.
 *
 * `npm run links -- --external` also visits the outside world: the live demos and the
 * repositories. That is not part of CI, because it would fail whenever someone else's
 * hosting is asleep rather than when this site is wrong. The free demo hosting sleeps and
 * can take a minute to wake, so each address gets a long timeout and a second chance.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve, sep } from 'node:path';

const root = 'dist';
const external = process.argv.includes('--external');

const htmlFiles = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) htmlFiles.push(p);
  }
};
walk(root);

/**
 * href/src values, plus the srcset candidates, in source order.
 *
 * `preconnect` and `dns-prefetch` are dropped first. They name an origin to open a connection
 * to early, not a document to fetch: https://fonts.googleapis.com answers 404 on its own and
 * that is correct, so checking it would be a permanent false alarm.
 */
function linksIn(html) {
  const out = [];
  const scanned = html.replace(/<link\b[^>]*\brel\s*=\s*"(?:preconnect|dns-prefetch)"[^>]*>/gi, '');
  for (const m of scanned.matchAll(/\b(?:href|src)\s*=\s*"([^"]*)"/g)) out.push(m[1]);
  for (const m of scanned.matchAll(/\bsrcset\s*=\s*"([^"]*)"/g))
    for (const part of m[1].split(',')) out.push(part.trim().split(/\s+/)[0]);
  return out;
}

const ids = (html) => new Set([...html.matchAll(/\bid\s*=\s*"([^"]+)"/g)].map((m) => m[1]));

const broken = [];
const externals = new Map(); // url -> pages that use it
let checked = 0;

for (const file of htmlFiles) {
  const html = readFileSync(file, 'utf8');
  const here = relative(root, file).split(sep).join('/');
  const pageIds = ids(html);

  for (const raw of linksIn(html)) {
    const link = raw.trim();
    if (!link || link.startsWith('data:')) continue;

    if (/^(https?:)?\/\//.test(link)) {
      const url = link.startsWith('//') ? 'https:' + link : link;
      if (!externals.has(url)) externals.set(url, []);
      externals.get(url).push(here);
      continue;
    }
    // mailto:, tel:, whatsapp links and the like: nothing to resolve on disk.
    if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;

    checked++;

    if (link.startsWith('#')) {
      const id = decodeURIComponent(link.slice(1));
      if (id && !pageIds.has(id)) broken.push(`${here}: #${id} — no element with that id on the page`);
      continue;
    }

    const [pathPart] = link.split('#');
    if (!pathPart) continue;
    const clean = decodeURIComponent(pathPart.split('?')[0]);
    const target = clean.startsWith('/') ? join(root, clean) : resolve(dirname(file), clean);

    const candidates = [target, join(target, 'index.html'), `${target}.html`];
    if (!candidates.some((c) => existsSync(c) && statSync(c).isFile())) {
      broken.push(`${here}: ${link} — nothing at ${relative(root, target).split(sep).join('/')}`);
    }
  }
}

if (broken.length) {
  console.error(`✗ ${broken.length} broken internal link(s):`);
  for (const b of broken) console.error('   ' + b);
  process.exit(1);
}
console.log(`✓ ${checked} internal links and anchors across ${htmlFiles.length} pages all resolve.`);

if (!external) {
  console.log(`  (${externals.size} external addresses not checked — run \`npm run links -- --external\`.)`);
  process.exit(0);
}

console.log(`\nChecking ${externals.size} external addresses. Sleeping demo hosting can take a minute.`);
const failures = [];
const blocked = [];
for (const [url, pages] of externals) {
  let status = 0;
  let ms = 0;
  for (const timeout of [45000, 150000]) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeout),
        // A plain, anonymous client name: nothing about whose site this is.
        headers: { 'user-agent': 'link-check/1.0' },
      });
      status = res.status;
      ms = Date.now() - started;
    } catch {
      status = 0;
      ms = Date.now() - started;
    }
    if (status && status < 400) break;
  }
  const slow = ms > 10000 ? `  ⚠ took ${Math.round(ms / 1000)}s to answer` : '';
  // 999 is LinkedIn's answer to anything that is not a person in a browser, and 403 or 429 is
  // the same idea elsewhere. That is not a broken link, but it is not a checked one either,
  // so report it as unchecked rather than claiming either way.
  const refused = status === 999 || status === 403 || status === 429;
  const ok = status > 0 && status < 400;
  const mark = ok ? '✓' : refused ? '?' : '✗';
  console.log(`  ${mark} ${(refused ? `${status} refused` : String(status || 'no answer')).padEnd(11)} ${url}${slow}`);
  if (refused) blocked.push(`${url} → ${status}: refuses automated checks, so it was not verified`);
  else if (!ok) failures.push(`${url} → ${status || 'no answer'} (linked from ${pages[0]})`);
}

if (blocked.length) {
  console.log(`\n? ${blocked.length} address(es) could not be checked:`);
  for (const b of blocked) console.log('   ' + b);
}
if (failures.length) {
  console.error(`\n✗ ${failures.length} external link(s) did not answer:`);
  for (const f of failures) console.error('   ' + f);
  process.exit(1);
}
console.log('\n✓ Every external address that allows checking answered.');
