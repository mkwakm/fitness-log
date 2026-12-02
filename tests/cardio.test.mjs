// 유산소: 세트 표가 시간(분)·거리(km). 소모 칼로리는 적은 시간으로, 페이스·거리 그래프.
// 예전에 무게×횟수로 적은 유산소 기록은 그 모양 그대로.
import { tab, text, wait, ago, openEx } from './lib.mjs';

export default async function (t) {
  const page = await t.open();
  await tab(page, 'workouts');

  // ── 폼: 유산소 이름이면 표가 시간·거리 ──
  await tab(page, 'now');
  await tab(page, 'now');
  await page.fill('#exName', '러닝머신');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await wait(page, 80);
  await tab(page, 'now');
  t.eq(await page.locator('#perSetBox .perset-row').count(), 1, '처음 하는 유산소는 한 줄');
  await tab(page, 'now');
  t.eq(await page.$$eval('#perSetBox input', (els) => els.map((e) => e.dataset.ps)), ['0:min', '0:km'], '칸은 시간·거리');
  await tab(page, 'now');
  t.ok(await page.locator('#perSetToggle').isHidden() && await page.locator('#warmupAuto').isHidden(), '"모든 세트 같게"·워밍업 자동은 숨김');
  await tab(page, 'now');
  t.eq(await page.locator('#perSetBox .perset-drop').count(), 0, '드롭 버튼 없음');
  await tab(page, 'now');
  await page.fill('[data-ps="0:min"]', '30');
  await tab(page, 'now');
  await page.fill('[data-ps="0:km"]', '5');
  await tab(page, 'now');
  await page.click('#workoutForm button[type=submit]');
  await wait(page, 100);
  const w = await page.evaluate(() => day().workouts[0]);
  t.eq(w.sets, [{ min: 30, km: 5, done: false }], '시간·거리로 저장 (무게·횟수 없음)');

  // ── 카드 ──
  t.ok(await page.evaluate(() => cardioMode(day().workouts[0])), '유산소 모드');
  await tab(page, 'workouts');
  await tab(page, 'workouts');
  t.eq(await page.$$eval('#workoutList .set-table.cardio .set-row:not(.head) input', (els) => els.map((e) => e.dataset.edit.split(':')[2])), ['min', 'km'], '카드 세트 칸도 시간·거리');
  t.ok((await text(page, '#workoutList .card-stats')).includes('30분 · 5km · 6:00/km'), `페이스 (${await text(page, '#workoutList .card-stats')})`);
  await tab(page, 'workouts');
  await tab(page, 'workouts');
  t.eq(await page.locator('#workoutList [data-add-warmup], #workoutList [data-drop-add]').count(), 0, '+ 워밍업·↘ 드롭 없음');
  t.eq(await page.evaluate(() => [minutesOf(day().workouts[0]), isEstimated(day().workouts[0])]), [30, false], '운동 시간 = 적은 시간 (추정 아님)');
  t.eq(await page.evaluate(() => burnOf(day().workouts[0], 70)), await page.evaluate(() => Math.round(metOf('러닝머신') * 70 * 0.5)), '소모 칼로리 = MET × 체중 × 적은 시간 (30분)');
  t.eq(await page.evaluate(() => volumeOf(day().workouts[0])), 0, '볼륨엔 안 들어감');
  t.eq(await page.evaluate(() => overloadTip('러닝머신')), null, '과부하 제안 없음');
  // ± 버튼: 시간 1분, 거리 0.5km
  await page.click('[data-step$=":0:min:1"]');
  await page.click('[data-step$=":0:km:1"]');
  await wait(page, 80);
  t.eq(await page.evaluate(() => [day().workouts[0].sets[0].min, day().workouts[0].sets[0].km]), [31, 5.5], '± 한 번에 시간 1분 · 거리 0.5km');
  await page.click('[data-add-set]');
  await wait(page, 80);
  t.eq(await page.evaluate(() => day().workouts[0].sets[1]), { min: 31, km: 5.5, done: false }, '+ 세트는 시간·거리 그대로 (인터벌)');
  await tab(page, 'workouts');
  await page.click('[data-del-set$=":1"]');
  await wait(page, 80);

  // ── 다음 날: 지난번 시간·거리 그대로 ──
  await page.evaluate(() => { currentDate = shiftDate(todayStr(), 2); render(); });
  await tab(page, 'now');
  await page.fill('#exName', '트레드밀');                 // 다른 이름이어도 같은 운동
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await wait(page, 80);
  await tab(page, 'now');
  t.eq(await page.$$eval('#perSetBox input', (els) => els.map((e) => e.value)), ['31', '5.5'], '지난번 시간·거리로 채움');
  t.ok((await text(page, '#exHint')).includes('31분 5.5km'), `지난번 줄 (${await text(page, '#exHint')})`);
  await tab(page, 'now');
  await page.fill('[data-ps="0:km"]', '6');
  await tab(page, 'now');
  await page.click('#workoutForm button[type=submit]');
  await wait(page, 100);

  // 카드의 ±는 거리 0.5km·시간 1분 단위 (무게·횟수와 다르다)
  await openEx(page, 0);
  const kmPlus = `[data-step="${await page.evaluate(() => day().workouts[0].id)}:0:km:1"]`;
  await page.click(kmPlus);
  await wait(page, 100);
  t.eq(await page.evaluate(() => day().workouts[0].sets[0].km), 6.5, '카드 ± 거리 0.5km');

  // ── 달력 · 상세 · 오운완 · 정리 글 ──
  await tab(page, 'history');
  await page.evaluate(() => { calPick = currentDate; calMonth = currentDate.slice(0, 7); renderCalendar(); });
  t.ok((await text(page, '#calDetail .cal-sets')).includes('31분 6.5km'), '달력 세트 칩: 시간·거리');
  t.ok((await text(page, '#calDetail .cal-ex-sum')).includes('31분 · 6.5km'), '달력 요약');
  await page.evaluate(() => openExSheet('러닝머신'));
  await wait(page, 100);
  const sheet = await text(page, '#exSheetBody');
  t.ok(sheet.includes('총 시간') && sheet.includes('62') && sheet.includes('총 거리') && sheet.includes('12'), `운동 상세: 총 시간·총 거리 (${sheet.slice(0, 80)})`);
  t.ok(sheet.includes('가장 멀리 6.5km') && sheet.includes('거리 그래프'), '가장 멀리 · 거리 그래프');
  t.eq(await page.locator('#exSheetBody svg.chart circle').count(), 2, '거리 그래프 점 2개');
  await page.keyboard.press('Escape');
  const card = await page.evaluate(() => shareCardData(currentDate).exercises[0]);
  t.eq(card.best, '31분 · 6.5km', '오운완 카드: 시간·거리');
  const report = await page.evaluate(() => recordText());
  t.ok(/러닝머신 \[유산소\][^\n]*: 31분 5\.5km/.test(report), '정리 글: 시간·거리');

  // ── 부위 버튼으로 유산소를 고르면 (목록에 없는 운동) ──
  await tab(page, 'workouts');
  await tab(page, 'now');
  await tab(page, 'now');
  await page.fill('#exName', '내맘대로운동');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await wait(page, 80);
  await tab(page, 'now');
  const before = await page.$$eval('#perSetBox input', (els) => els.map((e) => e.dataset.ps.split(':')[1]));
  await page.click('[data-part-pick="유산소"]');
  await wait(page, 80);
  await tab(page, 'now');
  const after = await page.$$eval('#perSetBox input', (els) => els.map((e) => e.dataset.ps.split(':')[1]));
  t.ok(before.includes('weight') && after.join() === 'min,km', '부위 버튼에서 유산소를 고르면 표가 시간·거리로');

  // ── 예전 무게×횟수 유산소 기록은 그대로 ──
  const legacy = await page.evaluate(() => {
    const w = { id: 'old', name: '사이클', minutes: 20, sets: [{ weight: null, reps: 20, done: true }] };
    return { mode: cardioMode(w), text: setsText(w), min: minutesOf(w) };
  });
  t.eq(legacy, { mode: false, text: '20회', min: 20 }, '예전 기록(횟수로 적은 사이클)은 그 모양 그대로');
  t.ok(await page.evaluate(() => !cardioMode({ name: '벤치프레스', sets: [{ min: 10 }] })), '유산소가 아닌 운동은 모드 아님');
  // ── 루틴·1RM 그래프와 만날 때 ──
  const rt = await page.evaluate(() => routineFrom([{ name: '러닝머신', sets: [{ min: 30, km: 5 }] }, { name: '벤치프레스', sets: [{ weight: 80, reps: 8 }] }]));
  t.ok(!('reps' in rt[0]) && rt[1].reps === 8, '루틴에 유산소는 횟수 없이 저장');
  await page.evaluate(() => { state.profile.split = { days: ['유산소날'], rest: [] }; state.profile.routines = { 유산소날: [{ name: '러닝머신', sets: 1, reps: 10 }] }; day().workouts = []; day().split = null; save(); render(); });
  const splitText = await text(page, '#splitCard');
  t.ok(splitText.includes('러닝머신 1세트') && !splitText.includes('10회'), `분할 카드의 루틴 목록에 유산소는 "×회" 없이 (${splitText.slice(0, 60)})`);
  await page.evaluate(() => renderLiftChart());
  t.ok(!(await page.$$eval('#liftPick option', (els) => els.map((e) => e.value))).includes('러닝머신'), '1RM 그래프 운동 고르기에 유산소는 없음');
  t.noErrors(page);
}
