// 끼니 세트: 늘 같이 먹는 것을 끼니째 저장 → 식단 폼에서 한 번에. 고른 끼니로 들어가고, 되돌리기·지우기.
import { tab, text, wait, ago } from './lib.mjs';

export default async function (t) {
  let answer = '아침 루틴';
  const page = await t.open({ dialog: (d) => (d.type() === 'prompt' ? d.accept(answer) : d.accept()) });
  await tab(page, 'meals');
  t.ok(await page.locator('#mealSets').isHidden(), '세트가 없으면 버튼 줄 없음');

  await page.evaluate(() => {
    day().meals.push(
      { id: 'm1', type: '아침', name: '그릭요거트', amount: '1개', kcal: 120, protein: 10 },
      { id: 'm2', type: '아침', name: '바나나', amount: '1개', kcal: 93, protein: 1 },
      { id: 'm3', type: '아침', name: '아메리카노', amount: '1잔', kcal: 10, protein: null },
      { id: 'm4', type: '점심', name: '제육덮밥', amount: '1그릇', kcal: 750, protein: 30 });
    save(); render();
  });
  t.eq(await page.locator('[data-save-meal-set]').count(), 1, '"세트로 저장"은 두 개 이상인 끼니에만 (점심 한 개는 없음)');
  t.ok((await page.locator('[data-save-meal-set]').boundingBox()).height >= 40, '버튼 높이 40px 이상');

  await page.click('[data-save-meal-set="아침"]');
  await wait(page, 100);
  const sets = await page.evaluate(() => state.profile.mealSets);
  t.eq(sets.length, 1, '세트 저장');
  t.eq(sets[0].name, '아침 루틴', '정한 이름');
  t.eq(sets[0].items.map((i) => [i.name, i.amount, i.kcal]), [['그릭요거트', '1개', 120], ['바나나', '1개', 93], ['아메리카노', '1잔', 10]], '음식·양·칼로리 그대로');
  t.ok(await page.locator('#mealSets').isVisible(), '식단 폼에 세트 버튼');
  t.ok((await text(page, '#mealSets')).includes('아침 루틴') && (await text(page, '#mealSets')).includes('223 kcal'), '이름과 합계 칼로리');
  t.ok((await text(page, '#myFoods')).includes('끼니 세트'), '맨 아래 끼니 세트 목록');

  // ── 다음 날: 버튼 한 번에 끼니째, 위에서 고른 끼니로 ──
  await page.evaluate(() => { currentDate = shiftDate(todayStr(), 1); render(); });
  await page.selectOption('#mealType', '간식');
  await page.click('[data-use-meal-set]');
  await wait(page, 100);
  const added = await page.evaluate(() => day().meals.map((m) => [m.type, m.name, m.kcal]));
  t.eq(added, [['간식', '그릭요거트', 120], ['간식', '바나나', 93], ['간식', '아메리카노', 10]], '고른 끼니(간식)에 세 개가 한 번에');
  t.ok(await page.evaluate(() => new Set(day().meals.map((m) => m.id)).size === 3 && !day().meals.some((m) => ['m1', 'm2', 'm3'].includes(m.id))), '새 id로 (원래 기록과 안 섞임)');
  t.ok((await text(page, '#mealSummary')).includes('223'), '합계에 바로 반영');
  t.ok(await page.locator('#undoBar').isVisible(), '잘못 눌렀을 때 되돌리기');
  await page.click('#undoBtn');
  await wait(page, 100);
  t.eq(await page.evaluate(() => day().meals.length), 0, '되돌리면 빠짐');

  // ── 같은 이름으로 다시 저장하면 바뀜, 이름을 비우면 취소 ──
  await page.evaluate(() => { currentDate = todayStr(); day().meals.push({ id: 'm5', type: '점심', name: '닭가슴살', amount: '100g', kcal: 109, protein: 23 }); save(); render(); });
  answer = '아침 루틴';
  await page.click('[data-save-meal-set="점심"]');
  await wait(page, 100);
  const after = await page.evaluate(() => state.profile.mealSets.map((s) => [s.name, s.items.map((i) => i.name)]));
  t.eq(after, [['아침 루틴', ['제육덮밥', '닭가슴살']]], '같은 이름이면 새 내용으로 바뀜 (세트 고치기)');
  answer = '';
  await page.click('[data-save-meal-set="아침"]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => state.profile.mealSets.length), 1, '이름을 비우면 저장 안 함');

  // ── 지우기 · 망가진 값 ──
  await page.click('[data-del-meal-set]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => state.profile.mealSets.length), 0, '세트 지우기');
  t.ok(await page.locator('#mealSets').isHidden(), '다 지우면 버튼 줄 숨김');
  t.eq(await page.evaluate(() => day().meals.length), 5, '이미 넣은 식단은 그대로');
  await page.evaluate(() => { state.profile.mealSets = [null, { id: 'x' }, { id: 'y', name: 'ok', items: [{ name: '밥', kcal: 300 }] }, 'oops']; render(); });
  t.eq(await page.locator('[data-use-meal-set]').count(), 1, '망가진 세트는 건너뜀');
  t.noErrors(page);
}
