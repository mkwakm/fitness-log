// 날짜 이동(버튼·스와이프·빠른 연타). 기록 탭 달력·검색은 calendar.test.mjs
import { tab, text, wait, ago } from './lib.mjs';

// main에 손가락 제스처를 흉내 낸다
const swipe = (page, from, to, y = 400, dy = 0) => page.evaluate(async ({ from, to, y, dy }) => {
  const main = document.querySelector('main');
  const fire = (type, x, yy) => main.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true,
    touches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: main, clientX: x, clientY: yy })],
    changedTouches: [new Touch({ identifier: 1, target: main, clientX: x, clientY: yy })] }));
  fire('touchstart', from, y);
  let moved = false;
  for (let i = 1; i <= 6; i++) {
    fire('touchmove', from + (to - from) * i / 6, y + dy * i / 6);
    if (main.style.transform) moved = true;
    await new Promise((r) => setTimeout(r, 16));
  }
  fire('touchend', to, y + dy);
  return moved;
}, { from, to, y, dy });

export default async function (t) {
  const page = await t.open({ context: { hasTouch: true, isMobile: true } });
  const today = ago(0);
  const date = () => page.evaluate(() => currentDate);

  // ── 버튼 ──
  await page.click('#prevDay');
  t.eq(await date(), ago(1), '‹ 누르는 즉시 날짜 확정 (연출을 기다리지 않음)');
  await wait(page, 450);
  t.ok(await page.locator('#todayBtn').isVisible(), '오늘이 아니면 "오늘" 버튼');
  await page.click('#todayBtn');
  await wait(page, 450);
  t.eq(await date(), today, '"오늘"로 복귀');
  t.ok(await page.locator('#todayBtn').isHidden(), '오늘엔 버튼 숨김');
  await page.click('#prevDay');
  await page.click('#prevDay');
  await wait(page, 600);
  t.eq(await date(), ago(2), '빠르게 두 번 누르면 이틀 (하루만 넘어가지 않음)');
  t.eq(await page.inputValue('#date'), ago(2), '화면의 날짜도 맞음');
  await page.click('#todayBtn');
  await wait(page, 450);

  // ── 스와이프 ──
  t.ok(await swipe(page, 300, 100), '손가락을 따라 화면이 밀림');
  await wait(page, 600);
  t.eq(await date(), ago(-1), '왼쪽으로 쓸면 다음 날');
  t.ok(await page.locator('#datePill').isVisible(), '날짜 알약이 뜸');
  t.eq(await page.evaluate(() => document.querySelector('main').style.transform), '', '연출 끝나면 제자리');
  await swipe(page, 100, 300);
  await wait(page, 600);
  t.eq(await date(), today, '오른쪽으로 쓸면 전날');
  await swipe(page, 300, 270);
  await wait(page, 400);
  t.eq(await date(), today, '조금만 쓸면 안 넘어감');
  await swipe(page, 200, 128, 500, -240);
  await wait(page, 400);
  t.eq(await date(), today, '세로 스크롤 중엔 날짜가 안 넘어감');
  await wait(page, 1500);
  t.ok(await page.locator('#datePill').isHidden(), '알약은 잠시 뒤 사라짐');

  // ── 연출 도중엔 못 누름 (화면과 날짜가 어긋나는 120ms) ──
  await page.evaluate(() => { day().workouts.push({ id: 'z', name: '스쿼트', sets: [{ weight: 80, reps: 8 }] }); save(); render(); });
  await tab(page, 'workouts');
  const guard = await page.evaluate(() => { stepDate(1); return getComputedStyle(document.querySelector('main')).pointerEvents; });
  t.eq(guard, 'none', '넘어가는 중엔 main을 못 누름');
  await wait(page, 600);
  t.ok(await page.evaluate(() => findWorkout('z') == null), '다른 날의 운동 id는 못 찾음 (호출부가 이를 견딤)');
  await page.click('#todayBtn');
  await wait(page, 450);

  // ── 운동이 주, 식단은 선택 ──
  t.eq(await page.evaluate(() => document.querySelector('.panel.active')?.id), 'workouts', '앱을 열면 운동 탭이 먼저');

  // ── 접히는 운동 카드 ──
  await page.evaluate(() => {
    day().workouts = [{ id: 'c1', name: '스쿼트', sets: [1, 2, 3].map(() => ({ weight: 80, reps: 8, done: false })) }];
    save(); render();
  });
  const head = page.locator('#workoutList .ex-head');
  t.eq((await head.textContent()).replace(/\s+/g, ' ').trim(), '스쿼트 3세트 ›', '접힌 카드엔 종목과 세트 수만');
  await tab(page, 'workouts');
  t.eq(await page.locator('#workoutList .set-row').count(), 0, '접혀 있으면 세트 표를 아예 안 그림');
  await head.click();
  await wait(page, 100);
  await tab(page, 'workouts');
  t.eq(await page.locator('#workoutList .set-row:not(.head)').count(), 3, '카드를 누르면 세트 표가 열림');
  await tab(page, 'workouts');
  t.ok(await page.locator('#workoutList [data-del-workout]').isVisible(), '삭제·순서 버튼도 열었을 때만');
  await head.click();
  await wait(page, 100);
  await tab(page, 'workouts');
  t.eq(await page.locator('#workoutList .set-row').count(), 0, '다시 누르면 접힘');

  // ── 도움말 ──
  await page.click('#menuBtn');
  await page.click('#helpBtn');
  t.ok(await page.locator('#helpSheet').isVisible(), '三 메뉴 → 도움말이 열림');
  t.ok(await page.locator('#menuSheet').isHidden(), '항목을 고르면 메뉴는 닫힘');
  t.ok((await text(page, '#helpBody')).includes('사진으로 기록'), '도움말에 식단 사진 설명이 들어 있음');
  await page.keyboard.press('Escape');
  await wait(page, 100);
  t.ok(await page.locator('#helpSheet').isHidden(), 'ESC로 닫힘');
  await page.click('#menuBtn');
  await page.click('#helpBtn');
  await page.goBack();
  await wait(page, 150);
  t.ok(await page.locator('#helpSheet').isHidden(), '휴대폰 뒤로가기로도 닫힘 (앱이 꺼지지 않음)');
  t.eq(await date(), today, '도움말을 닫아도 보고 있던 날짜 그대로');

  t.noErrors(page);
}
