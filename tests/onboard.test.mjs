// 첫 실행 안내: 빈 앱에서 한 번 (목표 → 내 정보 → 운동 방식). 초보 프로그램을 고르면 분할·루틴이 들어가
// "오늘은 ○○ 차례"에서 루틴으로 바로 시작한다. 기록이 있는 사람·건너뛴 사람에겐 다시 안 뜬다.
import { tab, text, wait } from './lib.mjs';

const WED = { clock: { time: new Date('2026-11-25T10:00:00+09:00') }, context: { timezoneId: 'Asia/Seoul' } };

export default async function (t) {
  const page = await t.open({ onboarding: true, ...WED });
  t.ok(await page.locator('#onboardSheet').isVisible(), '빈 앱을 처음 열면 안내');
  t.eq(await text(page, '#onboardStep'), '1 / 3', '1단계');
  t.eq(await page.locator('[data-ob-goal]').count(), 3, '목표 셋 (다이어트·유지·벌크업)');
  await page.click('[data-ob-goal="bulk"]');
  t.eq(await page.evaluate(() => state.profile.goalMode), 'bulk', '목표 → 하루 목표 탭과 같은 값');
  t.eq(await text(page, '#onboardStep'), '2 / 3', '2단계');
  await page.click('[data-ob-sex="m"]');
  await page.fill('#obAge', '29');
  await page.fill('#obHeight', '176');
  await page.fill('#obWeight', '72.5');
  const fs = await page.$$eval('#onboardBody input', (els) => els.map((e) => parseFloat(getComputedStyle(e).fontSize)));
  t.ok(fs.every((s) => s >= 16), '입력칸 16px 이상');
  await page.click('[data-ob-info]');
  t.eq(await page.evaluate(() => [state.profile.body, day().weight, state.profile.weight]), [{ sex: 'm', age: 29, height: 176 }, 72.5, 72.5], '내 정보·체중 저장');
  t.eq(await text(page, '#onboardStep'), '3 / 3', '3단계');
  t.eq(await page.locator('[data-ob-program]').count(), 4, '초보 프로그램 넷');
  const missing = await page.evaluate(() => STARTER_PROGRAMS.flatMap((p) => Object.values(p.days).flat().map(([n]) => n)).filter((n) => !EX_INFO.has(metKey(n))));
  t.eq(missing, [], '프로그램 운동은 모두 운동 목록에 있음 (부위·MET이 맞게)');
  await page.click('[data-ob-program="split3"]');
  await wait(page, 100);
  t.ok(await page.locator('#onboardSheet').isHidden(), '고르면 닫힘');
  t.eq(await page.evaluate(() => state.profile.split), { days: ['가슴·삼두', '등·이두', '하체·어깨'], rest: [0] }, '분할과 쉬는 요일');
  t.eq(await page.evaluate(() => Object.keys(state.profile.routines)), ['가슴·삼두', '등·이두', '하체·어깨'], '날마다 루틴');
  t.ok(await page.locator('#workouts').evaluate((e) => e.classList.contains('active')), '운동 탭으로');

  // ── 오늘은 ○○ 차례 → 루틴으로 시작 ──
  t.ok((await text(page, '#splitCard')).includes('오늘은 가슴·삼두 차례'), '첫날부터 오늘 차례');
  t.ok((await text(page, '#splitCard')).includes('벤치프레스 4세트 × 8회'), '루틴 목록이 보임');
  await page.click('[data-split-routine="가슴·삼두"]');
  await wait(page, 100);
  const ws = await page.evaluate(() => day().workouts.map((w) => [w.name, w.sets.length, w.sets[0].reps, w.sets[0].weight]));
  t.eq(ws[0], ['벤치프레스', 4, 8, null], '세트·횟수는 루틴대로, 무게는 비어 있음 (처음이라)');
  t.eq(ws.length, 5, '5종');
  t.eq(await page.evaluate(() => [day().split, day().plan]), ['가슴·삼두', '가슴·삼두'], '오늘 분할·계획으로 적힘');
  await tab(page, 'workouts');
  t.ok(await page.locator('#planCard').isVisible(), '계획 카드로 했음/남음');

  // ── 다시 열어도 안 뜸 ──
  await page.reload();
  await wait(page, 150);
  t.ok(await page.locator('#onboardSheet').isHidden(), '한 번 보면 다시 안 뜸');

  // ── 도움말에서 다시 ──
  await page.click('#menuBtn');
  await page.click('#helpBtn');
  await page.click('[data-onboard-open]');
  await wait(page, 100);
  t.ok(await page.locator('#onboardSheet').isVisible() && await page.locator('#helpSheet').isHidden(), '도움말 맨 아래에서 다시 열기');
  await page.goBack();
  await wait(page, 150);
  t.ok(await page.locator('#onboardSheet').isHidden() && await page.evaluate(() => layers.length === 0), '휴대폰 뒤로가기로 안내 창만 닫힘 (앱은 그대로)');
  await page.click('#menuBtn');
  await page.click('#helpBtn');
  await page.click('[data-onboard-open]');
  await wait(page, 100);
  await page.click('[data-ob-step="1"]');
  await page.click('[data-ob-info]');
  await page.evaluate(() => { state.profile.routines['하체'] = [{ name: '내 스쿼트', sets: 5, reps: 5 }]; });
  await page.click('[data-ob-program="ppl"]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => state.profile.routines['하체'][0].name), '내 스쿼트', '같은 이름의 내 루틴은 덮어쓰지 않음');
  t.ok(await page.evaluate(() => layers.length === 0 && document.body.classList.contains('sheet-open') === false), '다 닫히면 창 표시도 풀림');

  // ── 건너뛰기 ──
  const p2 = await t.open({ onboarding: true, ...WED });
  await page.waitForTimeout(50);
  await p2.click('#onboardClose');
  await wait(p2, 80);
  t.ok(await p2.locator('#onboardSheet').isHidden(), '✕로 건너뜀');
  await p2.reload();
  await wait(p2, 150);
  t.ok(await p2.locator('#onboardSheet').isHidden(), '건너뛰어도 다시 안 뜸');
  t.eq(await p2.evaluate(() => state.profile.split ?? null), null, '건너뛰면 아무것도 안 바꿈');

  // ── 기록이 있는 사람(예전부터 쓰던 기기)에겐 안 뜸 ──
  const p3 = await t.open({ onboarding: true, ...WED, init: () => {
    if (!localStorage.getItem('fitness-log-v1')) localStorage.setItem('fitness-log-v1', JSON.stringify({ days: { '2026-11-20': { meals: [], workouts: [{ id: 'x', name: '스쿼트', sets: [{ weight: 60, reps: 5 }] }], note: '' } }, profile: {} }));
  } });
  t.ok(await p3.locator('#onboardSheet').isHidden(), '기록이 있으면 안 뜸');
  t.noErrors(page);
  t.noErrors(p2, '건너뛰기');
  t.noErrors(p3, '기존 사용자');
}
