import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {chromium} from 'playwright';

const chapterOrder = ['project', 'tanzania', 'work_completed', 'topography', 'drillholes', 'subsurface', 'resource', 'ranking', 'mine_planning', 'metallurgy', 'accessibility', 'comparison'];
const mapModes = new Set(['project', 'tanzania', 'work_completed', 'ranking', 'accessibility', 'comparison']);
const {values: options} = parseArgs({options: {
  base: {type: 'string', default: 'http://localhost:3011'},
  chapters: {type: 'string', default: chapterOrder.join(',')},
  width: {type: 'string', default: '1366'},
  height: {type: 'string', default: '768'},
  output: {type: 'string', default: '.playwright-mcp/phase-a-d-review'},
  headed: {type: 'boolean', default: false},
}});
const viewport = {width: Number(options.width), height: Number(options.height)};
const chapters = options.chapters.split(',').map(value => value.trim()).filter(Boolean);
if (!chapters.length || chapters.some(chapter => !chapterOrder.includes(chapter))) throw new Error('Unknown or empty chapter selection');
const outputDir = join(process.cwd(), options.output);
await mkdir(outputDir, {recursive: true});
const layoutAudit = await readFile(new URL('./audit-presentation-layout.js', import.meta.url), 'utf8');
const browser = await chromium.launch({channel: 'chrome', headless: !options.headed});
const page = await browser.newPage({viewport, serviceWorkers: 'block'});
const pageErrors = [];
const failedRequests = [];
page.on('pageerror', error => pageErrors.push(error.message));
page.on('response', response => { if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`); });

const waitChapterReady = async chapter => page.waitForFunction(mode => {
  const deck = document.querySelector('.tanga-deck');
  if (!deck || deck.dataset.mode !== mode || deck.classList.contains('tanga-deck--transitioning')) return false;
  if (new Set(['project', 'tanzania', 'work_completed', 'ranking', 'accessibility', 'comparison']).has(mode)) return deck.dataset.mapState === 'ready';
  if (mode === 'metallurgy') return deck.querySelector('.tanga-process-canvas')?.dataset.ready === 'true';
  return deck.dataset.threeState === 'ready';
}, chapter, {timeout: 120_000});

const captures = [];
const capture = async (chapter, mode) => {
  await page.mouse.move(viewport.width - 2, 2);
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await page.waitForTimeout(350);
  const audit = await page.evaluate(layoutAudit);
  const filename = `${String(chapterOrder.indexOf(chapter) + 1).padStart(2, '0')}-${chapter}-${mode}-${viewport.width}x${viewport.height}.png`;
  const path = join(outputDir, filename);
  await page.screenshot({path, animations: 'disabled'});
  const item = {chapter, mode, viewport: `${viewport.width}x${viewport.height}`, screenshot: path,
    ready: audit.ready, overlaps: audit.overlaps, outside: audit.outside,
    controlsOutside: audit.controlsOutside, pageOverflow: audit.pageOverflow};
  captures.push(item);
  console.log(`${chapter} ${mode}: ready=${item.ready}; overlaps=${item.overlaps.length}; controls-out=${item.controlsOutside.length}; ${filename}`);
};

try {
  await page.goto(`${options.base}/#${chapters[0]}`, {waitUntil: 'domcontentloaded', timeout: 120_000});
  await waitChapterReady(chapters[0]);
  await page.getByRole('button', {name: 'Got it', exact: true}).click({timeout: 1500}).catch(() => {});

  for (let index = 0; index < chapters.length; index++) {
    const chapter = chapters[index];
    if (index > 0) {
      await page.locator('.tanga-scrubber__tick').nth(chapterOrder.indexOf(chapter)).click();
      await waitChapterReady(chapter);
    }

    await capture(chapter, 'cinema');
    await page.locator('.tanga-cinema__tools [aria-keyshortcuts="I"]').click();
    await page.waitForFunction(() => {
      const deck = document.querySelector('.tanga-deck');
      return deck?.classList.contains('tanga-deck--present') && !deck.classList.contains('tanga-deck--cinema');
    }, null, {timeout: 10_000});
    await capture(chapter, 'inspect');

    await page.getByRole('button', {name: 'Evidence', exact: true}).click();
    await page.getByRole('button', {name: 'Open chapter inspection'}).click();
    await page.waitForFunction(() => {
      const deck = document.querySelector('.tanga-deck');
      return deck && !deck.classList.contains('tanga-deck--present') && !deck.classList.contains('tanga-deck--cinema');
    }, null, {timeout: 10_000});
    await capture(chapter, 'explore');

    await page.locator('.tanga-cinema-return').click();
    await page.waitForFunction(() => document.querySelector('.tanga-deck')?.classList.contains('tanga-deck--cinema'), null, {timeout: 10_000});
    if (!mapModes.has(chapter) && chapter !== 'metallurgy') await waitChapterReady(chapter);
  }
} finally {
  await browser.close();
}

const report = {base: options.base, viewport, captureCount: captures.length, pageErrors, failedRequests, captures};
const reportPath = join(outputDir, `review-${viewport.width}x${viewport.height}.json`);
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
if (pageErrors.length || failedRequests.length || captures.some(item => item.outside.length || item.controlsOutside.length || item.pageOverflow)) process.exitCode = 1;
console.log(`Wrote ${reportPath}`);
