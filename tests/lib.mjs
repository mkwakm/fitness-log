// 테스트 공용 도구. 브라우저 찾기, 앱 열기, 판정(ok/eq), 오프라인 테스트용 작은 http 서버.
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, extname } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const APP = pathToFileURL(join(ROOT, 'index.html')).href;

// 클라우드 세션에는 /opt/pw-browsers에 크로미움이 깔려 있다.
// PC에서는 설치된 크롬(없으면 엣지)을 쓴다. 다른 걸 쓰려면 CHROME_PATH로 지정.
function findChromium() {
  if (process.env.CHROME_PATH) return { executablePath: process.env.CHROME_PATH };
  const base = '/opt/pw-browsers';
  if (existsSync(base)) {
    for (const d of readdirSync(base).filter((n) => n.startsWith('chromium-')).sort().reverse()) {
      // 클라우드 이미지에 따라 폴더 이름이 chrome-linux 또는 chrome-linux64
      for (const sub of ['chrome-linux', 'chrome-linux64']) {
        const p = join(base, d, sub, 'chrome');
        if (existsSync(p)) return { executablePath: p };
      }
    }
  }
  return null;
}

export async function launch() {
  const found = findChromium();
  if (found) return chromium.launch(found);
  for (const channel of ['chrome', 'msedge']) {
    try { return await chromium.launch({ channel }); } catch { /* 다음 후보 */ }
  }
  throw new Error('브라우저를 못 찾았어요. 크롬을 설치하거나 CHROME_PATH에 실행 파일 경로를 적어 주세요.');
}

// 한 파일(스위트)에서 쓰는 도구 모음
export function makeT(browser, name) {
  const results = [];
  const pages = [];
  const t = {
    name,
    browser,
    ok(cond, msg) {
      results.push({ ok: !!cond, msg });
      if (!cond) console.log(`    ❌ ${msg}`);
      else if (process.env.VERBOSE) console.log(`    ✅ ${msg}`);
    },
    eq(actual, expected, msg) {
      const same = JSON.stringify(actual) === JSON.stringify(expected);
      t.ok(same, same ? msg : `${msg} — 기대 ${JSON.stringify(expected)}, 실제 ${JSON.stringify(actual)}`);
    },
    // 새 컨텍스트(= 빈 localStorage)에서 앱을 연다. 기기 두 대를 흉내 낼 땐 두 번 부르면 된다.
    // clock: { time } 이면 그 시각에서 시작하는 가짜 시계 (page.clock.fastForward로 시간을 넘긴다)
    // onboarding: true면 첫 실행 안내를 띄운다 (기본은 이미 본 것으로 — 안 그러면 모든 테스트가 안내 창에 막힌다)
    async open({ url = APP, viewport = { width: 375, height: 812 }, init, context = {}, dialog, clock, onboarding = false } = {}) {
      const ctx = await browser.newContext({ viewport, ...context });
      const page = await ctx.newPage();
      if (clock) await page.clock.install(clock);
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const text = m.text();
        // 가짜 서버로 일부러 401 등을 돌려주는 테스트가 있어 "Failed to load resource"는 에러로 안 본다
        if (!text.startsWith('Failed to load resource')) page.errors.push(text);
      });
      page.on('dialog', (d) => (dialog ? dialog(d) : d.accept()));
      // 안내를 본 것으로: localStorage가 아니라 창 변수로 알린다. init 스크립트는 문서가 막 생길 때 돌아서,
      // 거기서 localStorage를 만지면(file://) 새로고침 뒤 저장된 기록이 빈 것으로 읽히는 일이 3번에 1번꼴로 났다.
      if (!onboarding) await page.addInitScript(() => { window.SKIP_ONBOARDING = true; });
      if (init) await page.addInitScript(init.fn ?? init, init.arg);
      await page.goto(url);
      await page.waitForSelector('#mealList', { state: 'attached' });
      pages.push(page);
      return page;
    },
    noErrors(page, label = '') {
      t.ok(page.errors.length === 0, `콘솔 에러 없음${label ? ` (${label})` : ''}${page.errors.length ? ': ' + page.errors.slice(0, 3).join(' | ') : ''}`);
    },
    results,
    async closeAll() { for (const p of pages) await p.context().close().catch(() => {}); },
  };
  return t;
}

// 페이지 안에서 자주 쓰는 동작
// 이미 그 탭이면 아무것도 안 한다 — 폼(지금 탭)과 카드(운동 탭)를 오가느라 자주 불린다.
export const tab = async (page, name) => {
  if (await page.evaluate((n) => document.querySelector(`[data-tab="${n}"]`)?.classList.contains('active'), name)) return;
  await page.click(`[data-tab="${name}"]`);
  await page.waitForTimeout(150);
};
export const text = async (page, sel) => ((await page.textContent(sel)) ?? '').replace(/\s+/g, ' ').trim();
export const wait = (page, ms) => page.waitForTimeout(ms);

// 운동 카드는 종목·세트 수만 보이게 접혀 있는 게 기본이다(폼으로 방금 넣은 것만 펼쳐진다).
// 세트 표·메모·기록처럼 속에 있는 것을 건드리려면 머리를 눌러 펼친다.
export async function openEx(page, i = 0) {
  await tab(page, 'workouts');   // 카드는 운동 탭에 있다
  const head = page.locator('#workoutList .ex-head').nth(i);
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await page.waitForTimeout(80);
}
export async function openAllEx(page) {
  const n = await page.locator('#workoutList .ex-head').count();
  for (let i = 0; i < n; i++) await openEx(page, i);
}

// 운동 폼으로 운동 하나 추가 (기본인 세트별 표를 쓴다). weight가 null이면 맨몸.
export async function addWorkout(page, name, { sets = 3, weight = null, reps = 10 } = {}) {
  await tab(page, 'now');          // 운동 추가 폼은 "지금" 탭에 있다
  await page.fill('#exName', name);
  await page.fill('#exSets', String(sets));
  await page.dispatchEvent('#exSets', 'input');
  for (let i = 0; i < sets; i++) {
    await page.fill(`[data-ps="${i}:weight"]`, weight == null ? '' : String(weight));
    await page.fill(`[data-ps="${i}:reps"]`, String(reps));
  }
  await page.click('#workoutForm button[type=submit]');
  await page.waitForTimeout(100);
  await tab(page, 'workouts');     // 넣고 나면 보통 카드를 본다 (앱은 "지금" 탭에 머문다)
}

// 서비스워커는 file://에서 안 돈다. 저장소 폴더를 그대로 내주는 작은 서버.
// overrides로 특정 파일 내용을 바꿔 "새 버전 배포"를 흉내 낼 수 있다(저장소 파일은 건드리지 않는다).
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png' };
export async function serve() {
  const overrides = new Map();
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const rel = path.replace(/^\/+/, '');
    try {
      const body = overrides.has(rel) ? overrides.get(rel) : await readFile(join(ROOT, rel));
      res.writeHead(200, { 'Content-Type': TYPES[extname(rel)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/`, overrides, close: () => new Promise((r) => server.close(r)) };
}

// 날짜 문자열 n일 전 (앱의 shiftDate와 같은 규칙: 로컬 날짜)
export function ago(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d - off).toISOString().slice(0, 10);
}

// 운동 시간 창 열기 (三 메뉴 → 운동 시간). 운동 탭의 카드에서 메뉴로 옮겼다.
export async function openTimer(page) {
  await page.click('#menuBtn');
  await page.click('#timerOpen');
  await page.waitForTimeout(100);
}

// 三 메뉴 → 동기화·백업 / 체중 추이 / 1RM 추이. 기록 탭 아래에 있던 카드를 메뉴 창으로 옮겼다.
// 이미 열려 있으면 그대로 둔다.
async function openMenuItem(page, item, sheet) {
  if (await page.locator(sheet).isVisible()) return;
  await page.click('#menuBtn');
  await page.click(item);
  await page.waitForTimeout(80);
}
export const openData = (page) => openMenuItem(page, '#dataOpen', '#dataSheet');
export const openLift = (page) => openMenuItem(page, '#liftOpen', '#liftSheet');
export const openWeight = (page) => openMenuItem(page, '#weightOpen', '#weightSheet');
