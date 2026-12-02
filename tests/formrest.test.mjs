// 운동 폼의 세트 수(−/+, 줄였다 늘려도 적어 둔 세트가 남음)와 운동마다 쉬는 시간(w.rest)
import { tab, text, wait, openEx } from './lib.mjs';

export default async function (t) {
  const page = await t.open();
  await tab(page, 'workouts');
  const rows = () => page.evaluate(() => perSet.map((s) => `${s.weight}x${s.reps}`));
  const fillRows = async (vals) => {
    for (const [i, [w, r]] of vals.entries()) {
      await tab(page, 'now');
      await tab(page, 'now');
      await page.fill(`[data-ps="${i}:weight"]`, String(w));
      await tab(page, 'now');
      await page.fill(`[data-ps="${i}:reps"]`, String(r));
    }
  };

  // ── 폼 모양: 시간 칸 대신 휴식 ──
  t.ok(!(await page.$('#exMinutes')), '폼에 시간(분) 칸 없음 (세트 수로 추정, 카드에서 고칠 수 있음)');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exRest'), '90', '휴식은 기본 휴식(90초)으로');
  await tab(page, 'now');
  t.ok((await page.$$eval('#exRest option', (x) => x.map((o) => o.textContent))).includes('끄기'), '휴식 "끄기"도 고를 수 있음');

  // ── 세트 수: 숫자를 지웠다 다시 쳐도 적어 둔 세트가 남음 ──
  await tab(page, 'now');
  await page.fill('#exName', '스쿼트');
  await wait(page, 50);
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exSets'), '4', '+ 누르면 4세트');
  await fillRows([[60, 10], [70, 9], [80, 8], [90, 7]]);
  await tab(page, 'now');
  await page.fill('#exSets', '');
  await tab(page, 'now');
  await page.dispatchEvent('#exSets', 'input');
  t.eq(await rows(), ['60x10', '70x9', '80x8', '90x7'], '숫자를 지우는 순간(빈칸)엔 표를 안 건드림');
  await tab(page, 'now');
  await page.fill('#exSets', '3');
  await tab(page, 'now');
  await page.dispatchEvent('#exSets', 'input');
  t.eq(await rows(), ['60x10', '70x9', '80x8'], '4 → 3: 마지막 세트만 빠지고 나머지는 그대로 (예전엔 1세트 값으로 다시 채워졌다)');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  t.eq(await rows(), ['60x10', '70x9', '80x8', '90x7'], '다시 늘리면 빠졌던 세트가 그대로 돌아옴');
  await tab(page, 'now');
  await page.click('[data-sets-step="-1"]');
  await tab(page, 'now');
  await page.click('[data-sets-step="-1"]');
  await tab(page, 'now');
  t.eq([await page.inputValue('#exSets'), await rows()], ['2', ['60x10', '70x9']], '− 두 번이면 2세트');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  t.eq(await rows(), ['60x10', '70x9', '80x8', '90x7', '90x7'], '빠졌던 것을 다 돌려준 뒤엔 마지막 세트를 따라 늘림');
  await tab(page, 'now');
  for (let i = 0; i < 6; i++) await page.click('[data-sets-step="-1"]');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exSets'), '1', '1세트 밑으로는 안 내려감');
  await tab(page, 'now');
  await page.fill('#exSets', '');
  await tab(page, 'now');
  await page.dispatchEvent('#exSets', 'input');
  await tab(page, 'now');
  await page.dispatchEvent('#exSets', 'change');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exSets'), '1', '빈칸으로 두고 나가면 지금 세트 수로 돌아옴');

  // 슈퍼세트 칸도 같이
  await tab(page, 'now');
  await page.fill('#exSets', '3');
  await tab(page, 'now');
  await page.dispatchEvent('#exSets', 'input');
  await tab(page, 'now');
  await page.click('#ssAdd');
  await page.fill('[data-pn="0"]', '바벨로우');
  await page.dispatchEvent('[data-pn="0"]', 'input');
  for (const [i, w] of [50, 55, 60].entries()) await page.fill(`[data-pps="0:${i}:weight"]`, String(w));
  await tab(page, 'now');
  await page.click('[data-sets-step="-1"]');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  t.eq(await page.evaluate(() => partners[0].sets.map((s) => s.weight)), [50, 55, 60], '슈퍼세트 칸도 줄였다 늘리면 그대로');
  await page.click('[data-pdel="0"]');

  // 다른 운동으로 바꿔 표를 새로 채우면 앞 운동의 빠진 세트는 버림
  await page.evaluate(() => {
    state.days[shiftDate(todayStr(), -3)] = { meals: [], note: '', workouts: [
      { id: 'b', name: '벤치프레스', rest: 120, sets: [{ weight: 70, reps: 8, done: true }, { weight: 70, reps: 8, done: true }] },
      { id: 'c', name: '바벨컬', rest: 0, sets: [{ weight: 30, reps: 10, done: true }] }] };
    save(); render();
    perSetTouched = false;
  });
  await tab(page, 'now');
  await page.fill('#exName', '레그프레스');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  await tab(page, 'now');
  await page.fill('[data-ps="3:weight"]', '200');
  await tab(page, 'now');
  await page.click('[data-sets-step="-1"]');
  await page.evaluate(() => { perSetTouched = false; });
  await tab(page, 'now');
  await page.fill('#exName', '벤치프레스');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await tab(page, 'now');
  await page.click('[data-sets-step="1"]');
  t.ok(!(await rows()).some((r) => r.startsWith('200')), '이름이 바뀌어 표를 새로 채웠으면 앞 운동의 세트는 안 돌아옴');

  // ── 휴식: 운동마다 ──
  await tab(page, 'now');
  t.eq(await page.inputValue('#exRest'), '120', '지난번 이 운동의 휴식(2분)으로');
  await tab(page, 'now');
  await page.fill('#exName', '바벨컬');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exRest'), '0', '지난번에 끄기였으면 끄기');
  await tab(page, 'now');
  await page.selectOption('#exRest', '60');
  await tab(page, 'now');
  await page.fill('#exName', '벤치프레스');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exRest'), '60', '직접 고른 휴식은 이름을 바꿔도 그대로');
  await tab(page, 'now');
  await page.click('#ssAdd');
  await page.fill('[data-pn="0"]', '덤벨플라이');
  await page.dispatchEvent('[data-pn="0"]', 'input');
  await tab(page, 'now');
  await page.click('#workoutForm button[type=submit]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => day().workouts.slice(-2).map((w) => [w.name, w.rest, w.minutes])), [['벤치프레스', 60, null], ['덤벨플라이', 60, null]],
    '넣으면 운동에 휴식 저장 (슈퍼세트 칸도 같은 휴식 — 한 바퀴 돌고 쉬니까), 시간은 비움');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exRest'), '90', '넣은 뒤 폼은 기본 휴식으로');
  await tab(page, 'now');
  await page.fill('#exName', '벤치프레스');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');
  await tab(page, 'now');
  t.eq(await page.inputValue('#exRest'), '60', '다음번엔 이번에 정한 휴식으로');
  await tab(page, 'now');
  await page.fill('#exName', '');
  await tab(page, 'now');
  await page.dispatchEvent('#exName', 'input');

  // 세트를 끝내면 그 운동의 휴식으로 타이머
  await page.evaluate(() => {
    day().workouts = [
      { id: 'x', name: '스쿼트', rest: 180, sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }] },
      { id: 'y', name: '바벨컬', rest: 0, sets: [{ weight: 30, reps: 10 }, { weight: 30, reps: 10 }] },
      { id: 'z', name: '레그컬', sets: [{ weight: 40, reps: 12 }, { weight: 40, reps: 12 }] }];
    save(); render();
  });
  const left = () => page.evaluate(() => (restEndAt ? Math.round((restEndAt - Date.now()) / 1000) : 0));
  await tab(page, 'workouts');
  await openEx(page, 0);
  await tab(page, 'workouts');
  await page.click('[data-toggle="x:0"]');
  t.eq(await left(), 180, '스쿼트 세트 완료 → 3분');
  t.ok(await page.evaluate(() => !$('#restBar').hidden), '아래 휴식 바가 뜸');
  await page.evaluate(() => stopRest());
  await openEx(page, 1);
  await tab(page, 'workouts');
  await page.click('[data-toggle="y:0"]');
  t.eq([await left(), await page.evaluate(() => $('#restBar').hidden)], [0, true], '휴식 "끄기"인 운동은 타이머 안 켬');
  await openEx(page, 2);
  await tab(page, 'workouts');
  await page.click('[data-toggle="z:0"]');
  t.eq(await left(), 90, '휴식을 안 정한 운동은 기본 휴식');
  await page.evaluate(() => stopRest());

  // 카드의 ⏱: 세트 완료를 안 눌러도 바로 쉬기
  t.eq(await text(page, '[data-rest-now="x"]'), '3:00', '카드에 그 운동의 휴식이 보임');
  await tab(page, 'workouts');
  await page.click('[data-rest-now="x"]');
  t.eq(await left(), 180, '⏱ 누르면 바로 타이머');
  await tab(page, 'workouts');
  await page.click('[data-rest-now="y"]');
  t.eq(await left(), 90, '"끄기"인 운동에서 ⏱을 누르면 기본 휴식');
  await page.evaluate(() => stopRest());

  // 카드에서 휴식 바꾸기 (접힘 안)
  await page.evaluate(() => { exMetaOpen.add('x'); render(); });
  await page.selectOption('[data-rest-sel="x"]', '150');
  t.eq(await page.evaluate(() => [day().workouts[0].rest, restFor('스쿼트')]), [150, 150], '카드에서 고치면 그 운동과 다음번 기본값이 바뀜');
  t.eq(await text(page, '[data-rest-now="x"]'), '2:30', '⏱ 버튼도 바뀜');

  // 망가진 값이 와도
  t.eq(await page.evaluate(() => [restOf({ name: '스쿼트', rest: '30' }), restOf({ name: '스쿼트', rest: -5 }), restOf({ name: '없는운동' })]), [150, 150, 90],
    '숫자가 아니거나 음수인 휴식은 무시하고 그 운동의 지난 값·기본값');

  // ── 화면 아래 ⏱ 버튼 (사용자: "타이머가 어딨는지 모르겠다") ──
  const fab = () => page.evaluate(() => ({ shown: !$('#restFab').hidden, text: $('#restFab').textContent.replace(/\s+/g, ' ').trim(), bar: !$('#restBar').hidden }));
  await page.evaluate(() => { stopRest(); day().workouts.forEach((w) => w.sets.forEach((s) => { s.done = false; s.doneAt = null; })); save(); render(); });
  t.eq(await fab(), { shown: true, text: '휴식 2:30', bar: false }, '오늘 운동이 있으면 운동 탭 아래에 ⏱ 버튼 (아직 다 안 한 첫 운동 스쿼트의 휴식)');
  await tab(page, 'meals');
  t.eq((await fab()).shown, true, '다른 탭에서도 보임 (사용자: "타이머는 항시 있는 걸로")');
  await tab(page, 'workouts');
  await page.click('#restFab');
  t.eq([await left(), (await fab()).shown, (await fab()).bar], [150, false, true], '누르면 휴식 바(카운트다운)로 바뀜');
  t.ok(await page.evaluate(() => document.body.classList.contains('has-dock')), '아래 바가 있으면 화면 아래를 띄움 (마지막 버튼이 안 가려지게)');
  await page.click('#restStop');
  t.eq([(await fab()).shown, (await fab()).bar], [true, false], '정지하면 다시 ⏱ 버튼');
  await openEx(page, 2);
  await tab(page, 'workouts');
  await page.click('[data-toggle="z:0"]');
  await page.evaluate(() => stopRest());
  t.eq((await fab()).text, '휴식 1:30', '방금 세트를 끝낸 운동(레그컬, 기본 휴식)의 휴식으로');
  await page.evaluate(() => {
    const y = shiftDate(todayStr(), -1);
    state.days[y] = { meals: [], note: '', workouts: [{ id: 'old', name: '벤치프레스', sets: [{ weight: 60, reps: 10 }] }] };
    currentDate = y; render();
  });
  t.eq((await fab()).text, `휴식 ${await page.evaluate(() => mmss(restOf(restTarget())))}`, '지난 날짜에서도 보임 (그 날 운동의 휴식)');
  await page.evaluate(() => { currentDate = todayStr(); day().workouts = []; save(); render(); });
  t.eq([(await fab()).shown, (await fab()).text, await page.evaluate(() => document.body.classList.contains('has-dock'))], [true, '휴식 1:30', true], '운동을 넣기 전에도 보임 (기본 휴식)');
  await page.evaluate(() => {
    day().workouts = [{ id: 'x', name: '스쿼트', rest: 150, sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }] }];
    save(); render();
  });

  // ── 휴대폰 화면 ──
  for (const vw of [375, 320]) {
    await page.setViewportSize({ width: vw, height: 700 });
    const r = await page.evaluate(() => { const b = $('#restFab').getBoundingClientRect(); return { h: b.height, inside: b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight }; });
    t.ok(r.h >= 44 && r.inside, `${vw}px ⏱ 버튼이 화면 안, 누르기 쉬운 크기 (${Math.round(r.h)}px)`);
  }
  await tab(page, 'workouts');
  await page.click('[data-rest-now="x"]').catch(async () => { await openEx(page, 0); await page.click('[data-rest-now="x"]'); });
  for (const vw of [375, 320]) {
    await page.setViewportSize({ width: vw, height: 800 });
    await openEx(page, 0);
    const r = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('#workoutList .set-btns')][0];
      const tops = [...btns.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().top));
      const bar = $('#restBar').getBoundingClientRect();
      return {
        over: document.documentElement.scrollWidth - innerWidth,
        oneRow: new Set(tops).size === 1,
        barH: Math.round(bar.height), barIn: bar.left >= 0 && bar.right <= innerWidth,
        // 안 보이는 탭의 요소는 높이가 0이라 빼고 센다 (세트 수 ±는 "지금" 탭, 세트 버튼은 운동 탭)
        small: [...document.querySelectorAll('[data-sets-step], .set-btns button, #restBar button')].filter((x) => x.getClientRects().length && x.getBoundingClientRect().height < 40).length,
        font: getComputedStyle($('#exSets')).fontSize,
      };
    });
    t.ok(r.over <= 0, `${vw}px 가로 넘침 없음`);
    t.ok(r.oneRow, `${vw}px 카드의 세트 버튼 넷이 한 줄`);
    t.ok(r.barH < 64 && r.barIn, `${vw}px 휴식 바가 한 줄로 화면 안에 (높이 ${r.barH}px)`);
    t.eq(r.small, 0, `${vw}px −/+·세트 버튼·휴식 바 버튼 40px 이상`);
    t.eq(r.font, '16px', `${vw}px 세트 칸 글자 16px (아이폰 확대 방지)`);
  }

  // ── ⏱ 버튼은 **운동 폼에 적고 있는 운동**의 휴식 ──
  // 사용자: "벤치프레스를 하는 중이면 입력하는 창에 벤치프레스가 있잖아, 그 휴식시간이 기본으로 들어가고
  //          운동이 바뀌면 타이머 시간도 바뀐다"
  await page.setViewportSize({ width: 414, height: 900 });
  await page.evaluate(() => {
    stopRest();
    restTouched = false;
    state.profile.restSec = 90;
    // 지난 기록으로 두 운동의 휴식을 정해 둔다 (restFor가 여기서 읽는다)
    state.days[shiftDate(todayStr(), -3)] = {
      meals: [], note: '', workouts: [
        { id: 'p1', name: '스쿼트', rest: 150, sets: [{ weight: 100, reps: 5 }] },
        { id: 'p2', name: '랫풀다운', rest: 45, sets: [{ weight: 50, reps: 10 }] },
      ],
    };
    day().workouts = [{ id: 'cur', name: '레그컬', rest: 60, sets: [{ weight: 40, reps: 12, done: true, doneAt: Date.now() }] }];
    $('#exName').value = '';
    save(); render();
  });
  const fabSec = () => page.evaluate(() => Number($('#restFab').dataset.sec));
  t.eq(await fabSec(), 60, '폼이 비었으면 예전처럼 카드에서 (방금 끝낸 레그컬 60초)');
  await tab(page, 'now');
  await tab(page, 'now');
  await page.fill('#exName', '스쿼트');
  await wait(page, 50);
  t.eq(await fabSec(), 150, '폼에 스쿼트를 치면 스쿼트의 지난 휴식(150초)으로 — 카드의 레그컬이 아니다');
  await tab(page, 'now');
  await page.fill('#exName', '랫풀다운');
  await wait(page, 50);
  t.eq(await fabSec(), 45, '폼의 운동이 바뀌면 시간도 바뀜 (랫풀다운 45초)');
  await tab(page, 'now');
  await page.fill('#exName', '처음해보는운동');
  await wait(page, 50);
  t.eq(await fabSec(), 90, '처음 하는 운동이면 기본 휴식(90초)');
  await tab(page, 'now');
  await page.selectOption('#exRest', '120');
  t.eq(await fabSec(), 120, '폼의 휴식 고르기를 바꾸면 ⏱ 버튼도 따라감');
  await tab(page, 'now');
  await page.selectOption('#exRest', '0');
  t.eq(await fabSec(), 90, '폼이 "끄기"면 기본 휴식 (⏱ 버튼은 늘 뭔가를 켤 수 있어야 한다)');
  await tab(page, 'now');
  await page.fill('#exName', '');
  await wait(page, 50);
  t.eq(await fabSec(), 60, '폼을 비우면 다시 카드 기준으로');

  // ── ±30초는 **이번 휴식만** ──
  // 사용자: "어떤 날은 컨디션이 안 좋아, 그러면 임의로 30초 늘릴 수 있는 거야, 그 세트만"
  await page.evaluate(() => startRest(90));
  await page.click('#restPlus');
  t.ok(Math.abs((await left()) - 100) <= 1, '+10초면 이번 휴식이 100초 (단위는 10초 — 사용자 요구)');
  await page.click('#restMinus');
  await page.click('#restMinus');
  t.ok(Math.abs((await left()) - 80) <= 1, '−10초 두 번이면 80초 (빼기도 된다)');
  t.eq(await page.textContent('#restMinus'), '−10초', '버튼 글자도 10초');
  t.eq(await page.evaluate(() => restOf(findWorkout('cur'))), 60, '±30초는 그 운동의 기본 휴식을 안 바꾼다 (다음 세트는 원래 값)');
  await page.evaluate(() => { restEndAt = Date.now() + 5000; drawRest(); });
  await page.click('#restMinus');
  t.eq(await left(), 0, '남은 시간보다 더 줄이면 휴식이 끝난다 (음수로 안 간다)');
  await page.evaluate(() => stopRest());

  t.noErrors(page);
}
