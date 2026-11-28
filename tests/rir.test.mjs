// 세트 강도(몇 개 더 할 수 있었나): 방금 완료한 세트 아래·집중 모드 휴식 화면에서 고르고, 과부하 제안이 반영한다.
import { tab, text, wait, ago, openEx } from './lib.mjs';

export default async function (t) {
  const page = await t.open();
  await tab(page, 'workouts');
  await page.evaluate(() => {
    day().workouts.push({ id: 'b', name: '벤치프레스', sets: [{ weight: 40, reps: 10, warmup: true, done: false }, { weight: 80, reps: 8, done: false }, { weight: 80, reps: 8, done: false }] });
    save(); render();
  });
  await openEx(page, 0);
  t.eq(await page.locator('.rir-pick').count(), 0, '완료한 세트가 없으면 안 뜸');
  await page.click('[data-toggle="b:0"]');                 // 워밍업 완료
  await wait(page, 80);
  t.eq(await page.locator('.rir-pick').count(), 0, '워밍업엔 안 뜸');
  await page.click('[data-toggle="b:1"]');
  await wait(page, 80);
  t.eq(await page.locator('.rir-pick').count(), 1, '방금 완료한 세트 아래에 하나만');
  t.eq(await page.$$eval('.rir-pick button', (els) => els.map((e) => e.textContent)), ['0', '1', '2', '3+'], '0 · 1 · 2 · 3+');
  t.ok(await page.$$eval('.rir-pick button', (els) => els.every((e) => e.getBoundingClientRect().height >= 40)), '버튼 높이 40px 이상');
  await page.click('[data-rir="b:1:1"]');
  await wait(page, 80);
  t.eq(await page.evaluate(() => day().workouts[0].sets[1].rir), 1, '누르면 기록');
  t.ok(await page.locator('[data-rir="b:1:1"]').evaluate((b) => b.classList.contains('on')), '고른 값이 눌린 것처럼');
  await page.click('[data-rir="b:1:1"]');
  await wait(page, 80);
  t.eq(await page.evaluate(() => 'rir' in day().workouts[0].sets[1]), false, '같은 걸 또 누르면 지움');
  await page.click('[data-rir="b:1:2"]');
  await page.click('[data-toggle="b:2"]');
  await wait(page, 80);
  t.ok(await page.locator('[data-rir^="b:2:"]').count() === 4 && await page.locator('[data-rir^="b:1:"]').count() === 0, '다음 세트를 끝내면 그 세트 아래로 옮겨 감');
  await page.click('[data-rir="b:2:0"]');
  await wait(page, 80);
  t.eq(await page.evaluate(() => day().workouts[0].sets.map((s) => s.rir ?? null)), [null, 2, 0], '세트마다 따로');
  t.ok(await page.evaluate(() => { const s = copySet(day().workouts[0].sets[2]); return !('rir' in s); }), '새 세트엔 안 따라감');
  t.ok((await page.evaluate(() => recordText())).includes('80×8 여유2'), '정리 글에 "여유2" (Claude가 읽게)');

  // ── 과부하 제안 ──
  const tip = (sets) => page.evaluate((sets) => {
    state.days[shiftDate(todayStr(), -3)] = { meals: [], note: '', workouts: [{ id: 'p', name: '스쿼트', sets }] };
    const t = overloadTip('스쿼트');
    return { t, text: t ? overloadText(t) : '', next: setsLikeLast('스쿼트', 0, null, { progress: true }).map((s) => s.weight) };
  }, sets);
  const base = [{ weight: 100, reps: 5, done: true }, { weight: 100, reps: 5, done: true }, { weight: 100, reps: 5, done: true }];
  let r = await tip(base);
  t.eq([r.t.kind, r.t.to], ['weight', 102.5], '강도를 안 적었으면 예전처럼 한 단위');
  r = await tip(base.map((s, i) => ({ ...s, rir: i === 2 ? 0 : 1 })));
  t.eq(r.t.kind, 'hold', '한계(0)까지 간 세트가 있으면 무게 유지');
  t.ok(r.text.includes('같은 무게'), `유지 안내 (${r.text})`);
  t.eq(r.next, [100, 100, 100], '다음 표도 올리지 않음');
  r = await tip(base.map((s) => ({ ...s, rir: 3 })));
  t.eq([r.t.kind, r.t.to, r.t.step], ['weight', 105, 5], '모든 세트에 3개 이상 남았으면 두 단위');
  t.ok(r.text.includes('여유가 많았어요') && r.text.includes('105kg'), `큰 폭 안내 (${r.text})`);
  t.eq(r.next, [105, 105, 105], '다음 표도 두 단위');
  r = await tip(base.map((s, i) => ({ ...s, rir: i ? 3 : null })));
  t.eq(r.t.step, 2.5, '일부만 적었으면 한 단위 (다 3+일 때만 크게)');
  r = await tip([{ weight: null, reps: 15, done: true, rir: 3 }, { weight: null, reps: 15, done: true, rir: 3 }]);
  t.eq([r.t.kind, r.t.to], ['reps', 18], '맨몸은 여유가 많으면 +3회');
  t.ok(await page.evaluate(() => rirOf({ rir: 'x' }) === null && rirOf({ rir: 7 }) === null && rirOf({ rir: 0 }) === 0), '망가진 값은 없는 것으로');

  // ── 집중 모드 휴식 화면 ──
  await page.evaluate(() => {
    delete state.days[shiftDate(todayStr(), -3)];
    day().workouts = [{ id: 'f', name: '바벨로우', rest: 90, sets: [{ weight: 60, reps: 10, done: false }, { weight: 60, reps: 10, done: false }] }];
    stopRest(); save(); render(); openFocus();   // 앞에서 세트를 끝내며 켜진 휴식은 끈다
  });
  await wait(page, 100);
  await page.click('[data-focus-done]');
  await wait(page, 100);
  t.ok(await page.locator('#focusBody .focus-restbox .rir-pick').isVisible(), '집중 모드 휴식 화면에 "몇 개 더?"');
  await page.click('#focusBody [data-rir="f:0:3"]');
  await wait(page, 80);
  t.eq(await page.evaluate(() => day().workouts[0].sets[0].rir), 3, '휴식 중에 고름');
  t.ok(await page.locator('#focusBody .focus-restbox').isVisible(), '고른 뒤에도 휴식 화면 그대로');
  t.noErrors(page);
}
