// 진짜 모델로 끝까지 한 번 — 식판 사진을 고르면 검토 화면이 어떻게 뜨는지.
// 테스트가 아니다(50MB 모델을 받고 1~2분 걸린다). 손으로 돌린다: node tests/_e2e.mjs [사진경로]
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, makeT, serve } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const photo = process.argv[2] ?? join(ROOT, 'tools/aihub/trays/2026-11-30-lunch.webp');
const site = await serve();
const browser = await launch();
const t = makeT(browser, 'e2e');
const page = await t.open({ url: site.url });
page.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text().slice(0, 160)); });
await page.click('[data-tab="meals"]');
await page.evaluate(() => saveUi({ vision: 'on' }));
await page.setInputFiles('#mealPhoto', photo);
await page.waitForFunction(() => pendingPhoto, null, { timeout: 60000 });
const id = await page.evaluate(() => pendingPhoto);
console.log('사진 담김:', id);

const t0 = Date.now();
const boxes = await page.evaluate(async (p) => {
  const b = await detectBoxes(p);
  return { head: !!(await loadDetectHead()), boxes: b };
}, id);
console.log(`detectBoxes ${(Date.now() - t0) / 1000}초 · 머리 ${boxes.head ? '읽음' : '못 읽음'} · 상자 ${boxes.boxes.length}개`);
boxes.boxes.forEach((b, i) => console.log(`  ${i + 1}: x=${b.x.toFixed(3)} y=${b.y.toFixed(3)} w=${b.w.toFixed(3)} h=${b.h.toFixed(3)} score=${b.score.toFixed(2)}`));

// 사람이 보는 길 그대로: 사진을 고르면 visionStart가 돌고, 상자가 2개 이상이면 검토 화면이 뜬다
const t1 = Date.now();
await page.evaluate((p) => visionStart(p), id);
await page.waitForFunction(() => scan && scan.rows.every((r) => !r.busy), null, { timeout: 180000 });
console.log(`검토 화면까지 ${(Date.now() - t1) / 1000}초`);
const rows = await page.evaluate(() => scan.rows.map((r) => [r.name, r.amount, r.kcal, (r.cands ?? []).join(' / ')]));
rows.forEach((r, i) => console.log(`  ${i + 1}: ${r[0] || '(빈칸)'} · ${r[1] ?? ''} · ${r[2] ?? ''}kcal · 후보 ${r[3] || '(없음)'}`));
await page.screenshot({ path: process.env.SHOT ?? 'scan-sheet.png', fullPage: true });
console.log('→', process.env.SHOT ?? 'scan-sheet.png');
await browser.close();
await site.close();
