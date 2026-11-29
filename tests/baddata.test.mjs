// 망가진(또는 일부러 만든) 백업·동기화 파일이 들어와도 앱이 열리고, 화면에 코드가 들어가지 않는지.
// 실제로 났던 것: 세트 목록의 null 하나로 모든 탭이 멈춤(저장돼서 새로고침해도 그대로), 등록 음식 null로 멈춤,
// 세트 무게·부위 목표·나이·키·루틴 세트 수의 '"><img …>'가 칸의 value="…"로 들어가 돌았다.
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tab, text, wait, openEx } from './lib.mjs';

const X = (tag) => `"><img src=x onerror="(window.__xss=window.__xss||[]).push('${tag}')">`;

export default async function (t) {
  // ── 백업 파일 가져오기(화면 흐름)로 망가진 기록 ──
  const page = await t.open();
  const y = await page.evaluate(() => shiftDate(todayStr(), -1));
  const backup = {
    days: {
      [y]: {
        meals: [{ id: 'm1', type: '점심', name: '김밥', amount: '1줄', kcal: '320', protein: X('protein') }, null, 'x'],
        workouts: [
          { id: 'w1', name: '벤치프레스', sets: [null, { weight: '60', reps: '8', done: true }, 'x', 5, { weight: X('weight'), reps: 5, done: true, drops: [null, { weight: X('drop'), reps: 3 }] }] },
          { id: 'w2', name: '러닝머신', sets: [{ min: X('min'), km: '5', done: true }] },
          { id: X('id'), name: '스쿼트', rest: X('rest'), sets: [{ weight: 100, reps: 5, rir: X('rir'), done: true }] },
        ],
        note: '', weight: X('dayweight'), water: X('water'), updatedAt: Date.now(),
      },
    },
    profile: {
      updatedAt: 9e15,
      foods: { 망가진음식: null, 내샐러드: { kcal100: 80, protein100: '5', units: { 그릇: '250', 숟가락: X('unit') } } },
      partGoals: { 가슴: '12', 등: X('partGoal') }, volGoals: { 가슴: 6000, 등: 'x' },
      mets: { 벤치프레스: 'x', 스쿼트: '6' }, parts: { 내운동: '등', 벤치프레스: X('part') },
      body: { sex: X('sex'), age: X('age'), height: '175' },
      plates: { bar: X('bar'), sizes: [20, X('size'), '10'] },
      routines: { 가슴날: [{ name: '벤치프레스', sets: X('rsets'), reps: [X('rreps'), 8] }, null, { name: null }], 망가진: 'x' },
      mealSets: [{ id: X('msid'), name: '아침 세트', items: [{ name: '요거트', amount: '1개', kcal: X('mskcal') }, null] }, null, { name: 'id 없음' }],
      split: { days: ['가슴', 5, '등'], rest: [X('rest'), 0, 9] },
      weeklyGoal: X('weeklyGoal'), restSec: 'x', weightStep: '5', theme: X('theme'),
    },
  };
  const file = join(mkdtempSync(join(tmpdir(), 'fl-')), 'backup.json');
  writeFileSync(file, JSON.stringify(backup));
  await page.setInputFiles('#importFile', file);
  await wait(page, 400);

  const d = await page.evaluate((y) => state.days[y], y);
  t.eq(d.workouts.map((w) => w.sets.length), [2, 1, 1], '객체가 아닌 세트(null·글자·숫자)는 버림');
  t.eq([d.workouts[0].sets[0].weight, d.workouts[0].sets[0].reps], [60, 8], '숫자로 읽히는 글자는 숫자로');
  t.eq(d.workouts[0].sets[1].weight, null, '숫자가 아닌 무게는 비움');
  t.eq(d.workouts[0].sets[1].drops.length, 1, '드롭 목록의 null도 버림');
  t.eq(d.workouts[0].sets[1].drops[0].weight, null, '드롭 무게도 숫자만');
  t.eq([d.workouts[1].sets[0].min, d.workouts[1].sets[0].km], [null, 5], '유산소 시간·거리도 숫자만');
  t.ok(/^[\w-]+$/.test(d.workouts[2].id), 'id는 data-… 속성에 들어가므로 영문·숫자·_-만');
  t.eq([d.workouts[2].rest, d.workouts[2].sets[0].rir], [null, null], '휴식·여유도 숫자만');
  t.eq(d.meals.length, 1, '객체가 아닌 식단은 버림');
  t.eq([d.meals[0].kcal, d.meals[0].protein], [320, null], '식단 칼로리·단백질도 숫자만');
  t.eq([d.weight, d.water], [null, null], '그 날 체중·물도 숫자만');

  const p = await page.evaluate(() => state.profile);
  t.eq(Object.keys(p.foods), ['내샐러드'], 'null 등록 음식은 버리고 멀쩡한 건 남김');
  t.eq([p.foods.내샐러드.protein100, p.foods.내샐러드.units], [5, { 그릇: 250 }], '음식 단백질·단위도 숫자만');
  t.eq([p.partGoals, p.volGoals], [{ 가슴: 12 }, { 가슴: 6000 }], '부위 목표는 숫자만 남김');
  t.eq([p.mets, p.parts], [{ 스쿼트: 6 }, { 내운동: '등' }], 'MET은 숫자, 부위는 있는 부위 이름만');
  t.eq(p.body, { age: null, height: 175 }, '내 정보: 성별은 m/f만, 나이·키는 숫자만');
  t.eq(await page.evaluate(() => plateCfg()), { bar: 20, sizes: [20, 10] }, '바 무게가 망가졌으면 기본 20kg (0kg 바가 되면 안 됨)');
  t.eq(p.routines, { 가슴날: [{ name: '벤치프레스', sets: null, reps: [0, 8] }] }, '루틴: 이름 없는 항목·배열 아닌 루틴은 버리고 세트·횟수는 숫자만');
  t.eq(p.mealSets.length, 1, 'id·items 없는 끼니 세트는 버림');
  t.ok(/^[\w-]+$/.test(p.mealSets[0].id) && p.mealSets[0].items.length === 1 && p.mealSets[0].items[0].kcal === null, '끼니 세트 id·칼로리도 정리');
  t.eq(p.split, { days: ['가슴', '등'], rest: [0] }, '분할: 이름은 글자만, 쉬는 요일은 0~6만');
  t.eq([p.weeklyGoal, p.restSec, p.weightStep, p.theme], [3, 90, 5, 'dark'], '숫자 설정이 망가졌으면 기본값, 글자 숫자는 숫자로');

  // 화면 곳곳을 열어도 멈추지 않고 코드가 돌지 않음
  for (const tb of ['workouts', 'meals', 'history']) await tab(page, tb);
  await page.evaluate((y) => { goToDate(y); }, y);
  await wait(page, 500);
  await tab(page, 'workouts');
  for (let i = 0; i < 3; i++) await openEx(page, i);
  // 창마다 따로 열고 닫는다 (한 번에 열고 닫으면 history.back()이 늦게 돌아 앱 밖으로 나간다)
  for (const [open, close] of [['openFocus()', 'closeFocus()'], ['openPlates(60)', 'closePlates()'], ['(openOnboard(), onboardStep = 1, renderOnboard())', 'closeOnboard()']]) {
    await page.evaluate(open);
    await wait(page, 200);
    await page.evaluate(close);
    await wait(page, 200);
  }
  await page.evaluate(() => { recordText(); shareCardData(currentDate); });
  await wait(page, 200);
  t.eq(await page.evaluate(() => window.__xss || []), [], '어느 칸의 HTML도 실행되지 않음');
  t.ok((await text(page, '#workoutList')).includes('벤치프레스'), '운동 카드가 그려짐');
  await page.reload();
  await wait(page, 300);
  t.ok(await page.evaluate((y) => state.days[y].workouts.length === 3 && !!document.querySelector('#workoutList'), y), '새로고침해도 열림');
  t.eq(await page.evaluate(() => window.__xss || []), [], '새로고침 뒤에도 실행되지 않음');
  t.noErrors(page, '가져오기');

  // ── 멀쩡한 기록은 그대로 (모양이 바뀌면 동기화할 때마다 날짜가 "바뀜"으로 보인다) ──
  const same = await page.evaluate(() => {
    const good = {
      meals: [{ id: 'a1', type: '아침', name: '오트밀', amount: '1그릇', kcal: 300, protein: 10, photo: null }],
      workouts: [
        { id: 'b1', name: '벤치프레스', minutes: null, rest: 90, ss: 'k1', note: '그립 넓게', sets: [{ weight: 60, reps: 8, done: true, doneAt: 1700000000000, rir: 2 }, { weight: 50, reps: 10, warmup: true, done: false, drops: [{ weight: 40, reps: 8 }] }] },
        { id: 'b2', name: '러닝머신', sets: [{ min: 30, km: 5, done: true }] },
      ],
      note: '메모', weight: 72.5, fat: 18, water: 6, split: '가슴', plan: null, bodyPhotos: [{ id: 'p1' }], updatedAt: 1700000000000,
    };
    return JSON.stringify(safeDay(structuredClone(good))) === JSON.stringify(good);
  });
  t.ok(same, '멀쩡한 날짜는 safeDay를 지나도 글자 하나 안 바뀜');
  const prof = await page.evaluate(() => {
    const good = { ...structuredClone(DEFAULT_PROFILE), weight: 72, routines: { 가슴: [{ name: '벤치프레스', reps: [12, 10, 8], sets: 3 }], 유산소: [{ name: '러닝머신', sets: 1 }] },
      partGoals: { 가슴: 12 }, mets: { 벤치프레스: 6 }, parts: { 풀오버: '등' }, body: { sex: 'm', age: 30, height: 175 }, plates: { bar: 20, sizes: [20, 10, 5] },
      mealSets: [{ id: 'q1', name: '아침', items: [{ name: '요거트', amount: '1개', kcal: 100, protein: 10 }] }], split: { days: ['가슴', '등'], rest: [0, 3] },
      foods: { 샐러드: { kcal100: 80, units: { 그릇: 250 } } } };
    return JSON.stringify(sanitizeProfile(structuredClone(good))) === JSON.stringify(good);
  });
  t.ok(prof, '멀쩡한 설정도 sanitizeProfile을 지나도 그대로');
}
