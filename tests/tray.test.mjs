// 식판 스캔: 사진 한 장에서 음식 여러 개. 한 사진을 여러 식단 줄이 나눠 가질 때의 처리와
// 검토 화면(#scanSheet) · 톡 쳐서 넣기 · 넣은 줄의 크롭 배우기.
// 가짜 엔진·사진 만들기는 vision.test.mjs와 같은 것을 쓴다 (실제 모델 50MB를 받지 않는다).
import { tab } from './lib.mjs';
import { fake, RED } from './vision.test.mjs';

export default async function (t) {
  // ── 한 사진을 여러 줄이 나눠 가질 때 ──
  const page = await t.open({ init: { fn: fake } });
  await tab(page, 'meals');
  await page.evaluate(() => {
    day().meals.push({ id: 'm1', type: '점심', name: '제육볶음', amount: '1인분', kcal: 420, photo: 'p1', box: [0.1, 0.1, 0.3, 0.3] });
    day().meals.push({ id: 'm2', type: '점심', name: '깍두기', amount: '1인분', kcal: 30, photo: 'p1', box: [0.5, 0.1, 0.3, 0.3] });
    save(); render();
  });
  t.eq(await page.evaluate(() => photoStillUsed('p1', 'm1')), true, '한 줄을 빼도 다른 줄이 그 사진을 쓴다');
  t.eq(await page.evaluate(() => photoStillUsed('p1', null)), true, '다른 줄을 빼지 않으면 그 사진은 쓰이는 중');
  t.eq(await page.evaluate(() => photoStillUsed('없는사진', 'm1')), false, '아무도 안 쓰는 사진은 거짓');
  await page.click('[data-del-meal="m1"]');
  t.eq(await page.evaluate(() => photosToDrop), [], '남은 줄이 쓰는 사진은 버리지 않는다');
  t.eq(await page.evaluate(() => [...labeledCrops().keys()]), ['p1#m2'], '여러 줄이 나눠 가진 사진은 통째로 배우지 않는다');
  await page.click('[data-del-meal="m2"]');
  t.eq(await page.evaluate(() => photosToDrop), ['p1'], '마지막 줄을 지우면 사진도 버린다');
  t.eq(await page.evaluate(() => safeDay({ meals: [{ id: 'a', box: [0, 0, 1, 1] }, { id: 'b', box: [0, 0, 'x', 1] }, { id: 'c', box: [0, 0, 1] }] }).meals.map((m) => m.box)),
    [[0, 0, 1, 1], undefined, undefined], '망가진 상자는 버린다');
  t.eq(await page.evaluate(() => safeDay({ meals: [{ id: 'a', box: [0, 0, 1, 1.5] }, { id: 'b', box: 'x' }] }).meals.map((m) => m.box)),
    [undefined, undefined], '0~1을 벗어난 상자도 버린다');

  // 사진 하나에 줄 하나면 사진 id 그대로 (지금까지 배운 벡터를 그대로 쓴다)
  await page.evaluate(() => {
    day().meals.push({ id: 'm3', type: '점심', name: '김치찌개', amount: '1인분', kcal: 300, photo: 'p9' });
    save(); render();
  });
  t.eq(await page.evaluate(() => [...labeledCrops().keys()]), ['p9'], '줄이 하나면 사진 통째로 배운다');
  t.eq(await page.evaluate(() => labeledCrops().get('p9')), '김치찌개', '이름은 그 줄의 이름');
}
