// 정체 감지: 1RM이 3번 연속 그 전 최고를 못 넘고 열흘 넘게 이어지면 디로드·종목 변경을 권한다.
// 올리라는 제안이 있을 땐 안 뜨고, 한 주 안에 몰아서 한 건 정체가 아니다.
import { tab, text, wait, openEx } from './lib.mjs';

export default async function (t) {
  const page = await t.open();
  const seed = (rows) => page.evaluate((rows) => {
    state.days = {};
    for (const [ago, sets] of rows) {
      state.days[shiftDate(todayStr(), -ago)] = { meals: [], note: '', workouts: [{ id: 'w' + ago, name: '벤치프레스', sets: sets.map(([weight, reps]) => ({ weight, reps, done: true })) }] };
    }
    save(); render();
  }, rows);
  // 40일 전 최고 100×5(1RM 117) → 21·14·7일 전 셋 다 못 넘음. 마지막 날은 2세트가 모자라 "올리세요"도 없다
  const STALL = [[40, [[100, 5], [100, 5]]], [21, [[97.5, 5], [97.5, 5]]], [14, [[100, 4], [100, 4]]], [7, [[100, 5], [100, 4]]]];
  await seed(STALL);
  const p = await page.evaluate(() => plateauTip('벤치프레스'));
  t.eq([p?.best, p?.runs, p?.since], [117, 3, await page.evaluate(() => shiftDate(todayStr(), -21))], '3번 연속 제자리 (최고 1RM 117, 21일 전부터)');
  t.eq(await page.evaluate(() => overloadTip('벤치프레스')), null, '마지막에 다 못 채웠으니 올리자는 제안은 없음');

  // ── 폼 · 카드 · 집중 모드 ──
  await tab(page, 'workouts');
  await page.fill('#exName', '벤치프레스');
  await page.dispatchEvent('#exName', 'input');
  t.ok((await text(page, '#exHint')).includes('3번 연속 1RM이 제자리'), '운동 폼 안내에');
  t.ok((await text(page, '#exHint')).includes('무게 −10%'), '디로드·종목 변경을 권함');
  await page.fill('#exName', '');
  await page.evaluate(() => { day().workouts.push({ id: 'today', name: '벤치프레스', sets: [{ weight: 100, reps: 5, done: false }, { weight: 100, reps: 5, done: false }] }); save(); render(); });
  await openEx(page, 0);
  t.eq(await page.locator('#workoutList .stall').count(), 1, '운동 카드에');
  await page.evaluate(() => openFocus());
  await wait(page, 100);
  t.eq(await page.locator('#focusBody .stall').count(), 1, '집중 모드 첫 세트에');
  await page.click('#focusClose');
  t.ok((await page.evaluate(() => recordText())).includes('정체 (1RM 3번 연속 제자리): 벤치프레스 (최고 117kg'), '정리 글 요약에 (Claude가 읽게)');

  // ── 안 뜨는 경우 ──
  const tipOf = async (rows) => { await seed(rows); return page.evaluate(() => plateauTip('벤치프레스')); };
  t.eq(await tipOf([...STALL.slice(0, 3), [7, [[102.5, 5], [100, 4]]]]), null, '최근에 최고를 넘었으면 정체 아님');
  t.eq(await tipOf([[40, [[100, 5]]], [6, [[97.5, 5]]], [4, [[100, 4]]], [2, [[100, 5]]]]), null, '한 주 안에 몰아서 한 세 번은 정체 아님');
  t.eq(await tipOf(STALL.slice(1)), null, '기록이 넷보다 적으면 판단 안 함');
  await seed([...STALL.slice(0, 3), [7, [[100, 5], [100, 5]]]]);
  t.eq(await page.evaluate(() => [overloadTip('벤치프레스')?.kind, !!plateauTip('벤치프레스'), plateauFor('벤치프레스', overloadTip('벤치프레스'))]), ['weight', true, null], '올리자는 제안이 있으면 정체는 안 띄움 (올릴 수 있으면 정체가 아니다)');
  await page.evaluate(() => {
    state.days = {};
    [40, 21, 14, 7].forEach((a) => { state.days[shiftDate(todayStr(), -a)] = { meals: [], note: '', workouts: [{ id: 'c' + a, name: '러닝머신', sets: [{ min: 30, km: 5, done: true }] }] }; });
    save();
  });
  t.eq(await page.evaluate(() => plateauTip('러닝머신')), null, '유산소는 안 봄');
  t.noErrors(page);
}
