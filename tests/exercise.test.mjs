// 운동별 메모와 운동 상세 화면
import { tab, text, wait, ago, openEx, openLift } from './lib.mjs';

export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => {
    const mk = (name, w, reps, note) => ({ id: crypto.randomUUID(), name, note: note ?? null,
      sets: [0, 1, 2].map(() => ({ weight: w, reps, done: true, doneAt: Date.now() })) });
    for (let i = 1; i < 40; i++) {
      const d = shiftDate(todayStr(), -i);
      const ws = [];
      if (i % 2 === 0) ws.push(mk('벤치프레스', 60 + Math.floor((40 - i) / 4), 10, i === 2 ? '와이드그립' : null));
      if (i % 3 === 0) ws.push(mk('턱걸이', null, 8 + (i % 3)));
      state.days[d] = { meals: [], workouts: ws, note: '' };
    }
    save(); render();
  });
  await tab(page, 'workouts');

  // ── 운동별 메모 ──
  await tab(page, 'now');
  await tab(page, 'now');
  await page.fill('#exName', '벤치프레스');
  await wait(page, 80);
  t.ok((await text(page, '#exHint')).includes('메모 와이드그립'), '폼 안내에 지난번 메모가 따라옴');

  // ── "지난번" 줄을 누르면 그 운동의 전체 기록 ──
  // 이름 칸은 글자를 치는 곳이라 누르는 걸 가로챌 수 없어서, 화면에 버튼을 더 얹지 않고 이 줄을 쓴다.
  t.ok(await page.locator('#exHint [data-ex-log]').isVisible(), '"지난번" 줄이 누를 수 있는 것으로 보임');
  await page.click('#exHint [data-ex-log]');
  t.ok(await page.locator('#exSheet').isVisible(), '누르면 운동 상세가 열림');
  t.eq(await text(page, '#exSheetTitle'), '벤치프레스', '그 운동의 기록');
  t.ok((await text(page, '#exSheet')).includes('최고'), '최고 기록까지 들어 있음');
  await page.click('#exSheetClose');
  t.ok(await page.locator('#exSheet').isHidden(), '닫힘');
  await tab(page, 'now');
  await page.fill('#exName', '처음해보는운동');
  await wait(page, 80);
  t.eq(await page.locator('#exHint [data-ex-log]').count(), 0, '처음 하는 운동은 볼 기록이 없으니 안 뜸');
  await page.fill('#exName', '벤치프레스');
  await wait(page, 80);
  await tab(page, 'now');
  await page.click('#workoutForm button[type=submit]');
  t.ok((await text(page, '#workoutList')).includes('메모 와이드그립'), '카드의 지난번 줄에도');
  await tab(page, 'workouts');
  await page.fill('.ex-note', '  발 고정  ');
  await tab(page, 'workouts');
  await page.locator('.ex-note').blur();
  t.eq(await page.evaluate(() => day().workouts[0].note), '발 고정', '메모 저장 (앞뒤 공백 정리)');
  await tab(page, 'workouts');
  await page.fill('.ex-note', '   ');
  await tab(page, 'workouts');
  await page.locator('.ex-note').blur();
  t.eq(await page.evaluate(() => day().workouts[0].note), null, '비우면 null');
  await tab(page, 'workouts');
  await page.fill('.ex-note', '발 고정');
  await tab(page, 'workouts');
  await page.locator('.ex-note').blur();

  // ── 부위: 이름으로 짐작하되 직접 고른 게 이긴다 ──
  t.eq(await page.evaluate(() => ['벤치프레스', '바벨컬', '케이블푸시다운', '레그컬', '풀오버'].map(autoPart)),
    ['가슴', '이두', '삼두', '하체', '가슴'], '이름으로 짐작: 팔은 이두·삼두로 나뉘고, 레그컬은 하체');
  await tab(page, 'now');
  await page.fill('#exName', '풀오버');
  await wait(page, 80);
  t.eq(await page.evaluate(() => [...document.querySelectorAll('#partPick .part-chip')].map((b) => b.textContent.trim())),
    ['가슴', '등', '하체', '어깨', '이두', '삼두', '코어', '유산소'], '폼에 부위 버튼 8개');
  t.eq(await page.evaluate(() => document.querySelector('#partPick .part-chip.on')?.textContent.trim()), '가슴', '안 고르면 짐작한 부위가 눌려 있음');
  await page.click('[data-part-pick="등"]');
  await tab(page, 'now');
  await page.click('#workoutForm button[type=submit]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => partOf('풀오버')), '등', '직접 고른 부위로 저장 (풀오버는 가슴인지 등인지 앱이 모른다)');
  t.eq(await page.evaluate(() => partOf('  풀오버 ')), '등', '표기가 조금 달라도 같은 운동으로 봄');
  t.eq(await page.evaluate(() => state.profile.parts['덤벨풀오버']), '등', '이름에 붙여 기억 (다음에 또 안 골라도 됨). 풀오버는 덤벨풀오버의 다른 이름이라 정식 이름 키로');
  t.ok(await page.evaluate(() => dayParts(day()).includes('등')), '달력·밸런스에도 고른 부위로 들어감');
  await page.evaluate(() => { $('#exName').value = '벤치프레스'; updateExHint(); });
  await tab(page, 'now');
  await page.click('#workoutForm button[type=submit]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => state.profile.parts['벤치프레스']), undefined, '짐작과 같은 부위를 고르면 굳이 저장하지 않음');

  // 카드에서도 고칠 수 있고, 같은 걸 다시 누르면 자동으로 돌아간다
  await page.evaluate(() => { day().workouts = [{ id: 'p', name: '풀오버', sets: [{ weight: 20, reps: 10 }] }]; save(); render(); });
  await tab(page, 'workouts');
  await tab(page, 'workouts');
  await page.click('#workoutList .ex-head');
  await wait(page, 100);
  await tab(page, 'workouts');
  await page.click('#workoutList [data-meta-id] summary');
  await tab(page, 'workouts');
  await page.click('#workoutList [data-set-part="풀오버"][data-part="등"]');
  await wait(page, 100);
  t.eq(await page.evaluate(() => partOf('풀오버')), '가슴', '카드에서 같은 부위를 다시 누르면 짐작한 값으로 되돌아감');

  // 예전 기록의 '팔' 목표·부위는 이두·삼두로 옮겨진다
  const moved = await page.evaluate(() => {
    const p = { partGoals: { 팔: 12, 가슴: 10 }, parts: { 풀오버: '팔' } };
    migrateArmParts(p);
    return p;
  });
  t.eq(moved, { partGoals: { 가슴: 10, 이두: 6, 삼두: 6 }, parts: { 풀오버: '가슴' } }, "예전 '팔' 목표는 반씩 이두·삼두로");

  // ── 상세 열기 ──
  await page.evaluate(() => {
    day().workouts = [{ id: 'b', name: '벤치프레스', note: '발 고정', sets: [{ weight: 60, reps: 10, done: true }] }];
    save(); render();
  });
  await openEx(page);
  await page.click('[data-ex-detail]');
  t.ok(await page.locator('#exSheet').isVisible(), '이름을 누르면 상세가 열림');
  t.eq(await text(page, '#exSheetTitle'), '벤치프레스', '제목');
  const stats = await page.evaluate(() => {
    const log = exerciseLog('벤치프레스');
    return { days: new Set(log.map((x) => x.date)).size, sets: log.reduce((n, x) => n + countedSets(x.w).length, 0) };
  });
  t.ok((await text(page, '#exSheetBody')).includes(`${stats.days}번 함`), `한 날 수 (${stats.days})`);
  t.ok((await text(page, '.sheet-body .tiles')).includes(String(stats.sets)), `총 세트 (${stats.sets})`);
  t.ok((await text(page, '#exSheetBody')).includes('발 고정') && (await text(page, '#exSheetBody')).includes('와이드그립'), '메모 모음');
  t.ok(await page.locator('#exSheetBody .chart').count() === 1, '1RM 그래프');
  t.ok((await text(page, '#exSheetBody')).includes('1RM 그래프') && !(await text(page, '#exSheetBody')).includes('추이'), '제목도 "추이" 대신 "그래프"');
  t.ok(await page.evaluate(() => document.body.classList.contains('sheet-open')), '뒤 화면 스크롤 잠금');

  // ── 기록 화면의 생김새: 머리 숫자 하나 · 태그 · 최근 12주 띠 · 표 ──
  t.ok((await text(page, '#exSheetBody .ex-hero')).includes('최고 1RM'), '머리에 최고 1RM 하나');
  t.ok(/^\+\d/.test(await text(page, '.ex-delta')), `처음보다 얼마나 늘었는지 (${await text(page, '.ex-delta')})`);
  t.eq(await page.locator('#exSheetBody .ex-tag').count(), 5, '부위 · MET · 몇 번 · 마지막 · 처음 태그');
  t.eq(await page.locator('#exSheetBody .freq-col').count(), 12, '최근 12주 띠는 12칸');
  t.ok(await page.locator('#exSheetBody .freq-col > i').count() > 0, '운동한 주는 막대가 찬다');
  t.eq(await page.locator('#exSheetBody .ex-th > span').allTextContents(), ['날짜', '최고 세트', '세트', '볼륨'], '표 머리 네 칸');
  t.eq(await page.locator('#exSheetBody .ex-rec').nth(1).locator('.cal-set').count(), 3, '세트가 여러 개인 줄은 세트 칩까지');
  t.ok(await page.locator('#exSheetBody .ex-rec .ex-amt .bar > span').count() > 0, '줄마다 볼륨 막대');
  // PR 사다리: 예전 기록을 넘긴 날만 (처음 해 본 날은 비교할 게 없다)
  const prRows = await page.locator('#exSheetBody .ex-rec .cal-pr').count();
  t.ok(prRows >= 3, `올라간 날마다 PR 배지 (${prRows}줄)`);
  t.eq(await page.locator('#exSheetBody .ex-rec').last().locator('.cal-pr').count(), 0, '처음 한 날엔 PR이 안 붙는다');

  // ── 닫기: ESC / ✕ / 뒤로가기, history가 쌓이지 않음 ──
  await page.keyboard.press('Escape');
  t.ok(await page.locator('#exSheet').isHidden(), 'ESC로 닫힘');
  const len0 = await page.evaluate(() => history.length);
  await page.click('[data-ex-detail]');
  await page.click('#exSheetClose');
  await wait(page, 150);
  await page.click('[data-ex-detail]');
  await page.click('#exSheetClose');
  await wait(page, 150);
  t.eq(await page.evaluate(() => history.length), len0, '✕로 여러 번 여닫아도 history가 쌓이지 않음');
  await page.click('[data-ex-detail]');
  await page.goBack();
  await wait(page, 200);
  t.ok(await page.locator('#exSheet').isHidden(), '뒤로가기로 닫힘');
  t.ok(await page.evaluate(() => typeof state === 'object'), '뒤로가기에 앱이 안 꺼짐');

  // ── 열어 둔 채 기록이 바뀌면 갱신 ──
  await page.click('[data-ex-detail]');
  const rows0 = await page.locator('#exSheetBody .ex-rec').count();
  await page.evaluate(() => { day().workouts.push({ id: 'x', name: '벤치프레스', sets: [{ weight: 100, reps: 5, done: true }] }); save(); render(); });
  t.eq(await page.locator('#exSheetBody .ex-rec').count(), rows0 + 1, '열어 둔 상세가 같이 갱신됨');

  // ── 시트 안에서 좌우로 쓸어도 날짜가 안 넘어감 ──
  const d0 = await page.evaluate(() => currentDate);
  await page.locator('#exSheetBody').hover();
  await page.mouse.down(); await page.mouse.move(40, 300); await page.mouse.move(340, 300); await page.mouse.up();
  await wait(page, 200);
  t.eq(await page.evaluate(() => currentDate), d0, '시트 안 스와이프는 날짜를 안 바꿈');

  // ── 날짜를 누르면 그 날로 ──
  const target = await page.locator('#exSheetBody .ex-rec .ex-date').nth(2).getAttribute('data-goto');
  await page.locator('#exSheetBody .ex-rec .ex-date').nth(2).click();
  await wait(page, 200);
  t.eq(await page.evaluate(() => [currentDate, $('#exSheet').hidden]), [target, true], '기록 날짜를 누르면 그 날로 가고 상세는 닫힘');

  // ── 맨몸 운동 ──
  await page.evaluate(() => openExSheet('턱걸이'));
  t.ok((await text(page, '.sheet-body .tiles')).includes('총 횟수'), '맨몸 운동은 볼륨 대신 총 횟수');
  t.ok((await text(page, '#exSheetBody')).includes('최고 횟수 그래프'), '1RM 대신 최고 횟수 그래프 (맨몸은 1RM이 없다)');
  t.eq(await page.locator('#exSheetBody .ex-th > span').allTextContents(), ['날짜', '최고 세트', '세트', '횟수'], '맨몸 표 머리는 볼륨 대신 횟수');
  t.ok((await text(page, '#exSheetBody .ex-hero')).includes('최고 횟수'), '머리도 최고 횟수');
  await page.keyboard.press('Escape');

  // ── 三 메뉴 → 1RM 추이의 "자세히" ──
  await openLift(page);
  await page.click('#liftDetail');
  t.eq(await text(page, '#exSheetTitle'), await page.evaluate(() => liftPick), '1RM 창에서도 열림');
  t.ok(await page.evaluate(() => !!document.elementFromPoint(200, 300)?.closest('#exSheet')), '상세가 1RM 창 위에 뜸');
  await page.keyboard.press('Escape');
  t.ok(await page.locator('#liftSheet').isVisible() && await page.locator('#exSheet').isHidden(), 'ESC: 상세만 닫히고 1RM 창으로 돌아옴');
  await page.keyboard.press('Escape');
  t.ok(await page.locator('#liftSheet').isHidden(), '한 번 더 ESC면 1RM 창도 닫힘');

  // ── 많아도 30개까지만 ──
  await page.evaluate(() => {
    for (let i = 0; i < 80; i++) state.days[shiftDate(todayStr(), -(100 + i))] = { meals: [], note: '',
      workouts: [{ id: 'o' + i, name: '벤치프레스', sets: [{ weight: 50, reps: 10, done: true }] }] };
    save(); openExSheet('벤치프레스');
  });
  t.ok(await page.evaluate(() => exerciseLog('벤치프레스').length) > 90, '기록 90개 넘음');
  t.ok((await text(page, '#exSheetBody')).includes('최근 30개'), '30개까지만 그리고 그렇다고 알려줌');
  await page.keyboard.press('Escape');

  // ── 메모로 검색 ──
  await tab(page, 'history');
  await page.click('[data-cal-search]');
  await page.fill('#historySearch', '와이드그립');
  await wait(page, 150);
  t.eq(await page.locator('#historyList .history-day').count(), 1, '운동 메모로도 검색됨');
  t.noErrors(page);
}
