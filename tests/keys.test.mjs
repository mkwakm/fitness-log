// 사용자가 적은 이름이 객체 키가 되는 곳: constructor·toString·__proto__ 같은 이름이
// Object의 함수를 꺼내 와서 터지거나(분할 카드가 throw하면 render()가 중간에 멈춘다) 조용히 사라지면 안 된다.
import { tab, text, wait } from './lib.mjs';

export default async function (t) {
  for (const bad of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const page = await t.open({ dialog: (d) => d.accept(d.type() === 'prompt' ? bad : undefined) });
    // 분할 이름 → 분할 카드 (루틴이 없어도 루틴을 찾는다)
    await page.evaluate((bad) => { state.profile.split = { days: [bad, '등'], rest: [] }; save(); render(); }, bad);
    t.ok((await text(page, '#splitCard')).includes(`오늘은 ${bad} 차례`), `분할 이름 "${bad}"도 분할 카드가 그려짐`);
    t.ok(await page.evaluate(() => document.querySelector('#restFab').hidden === false), `"${bad}" 뒤에 그리는 것(휴식 버튼)까지 그려짐 — render가 중간에 안 멈춤`);
    // 오늘 계획 이름
    t.eq(await page.evaluate((bad) => { day().plan = bad; save(); render(); return planItems(); }, bad), null, `계획 이름 "${bad}": 없는 루틴으로 봄`);
    // 루틴 저장
    await page.evaluate(() => { day().plan = null; day().workouts = [{ id: 'w', name: '스쿼트', sets: [{ weight: 60, reps: 5 }] }]; saveRoutine(); });
    const saved = await page.evaluate((bad) => Object.hasOwn(state.profile.routines || {}, bad), bad);
    if (bad === '__proto__' || bad === 'constructor') t.ok(!saved, `"${bad}"는 루틴 이름으로 안 받음 (알려 줌)`);
    else t.ok(saved && (await page.evaluate((bad) => routineOf(bad)?.[0]?.name, bad)) === '스쿼트', `"${bad}" 루틴은 그대로 저장·불러옴`);
    t.ok(await page.evaluate(() => Object.getPrototypeOf(state.profile.routines || {}) === Object.prototype), '루틴 표의 프로토타입은 그대로');
    t.ok(await page.evaluate(() => Object.getPrototypeOf(state.profile.foods || {}) === Object.prototype), '등록 음식 표의 프로토타입도 그대로');
    await page.evaluate((bad) => rememberFood(bad, '100g', 500, 10), bad);
    t.ok(await page.evaluate(() => Object.getPrototypeOf(state.profile.foods || {}) === Object.prototype), `음식 "${bad}" 기억하기가 표를 망가뜨리지 않음`);
    t.noErrors(page, bad);
  }
}
