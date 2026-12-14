// 맨몸 운동 볼륨(BW_LOAD)과 어시스트 기구.
//  · 맨몸 운동은 볼륨에 "체중 × 비율"을 더한다 — 비율은 힘판 실측·원 논문 계산값이라 바뀌면 지난 기록이 달라진다.
//  · 최고 기록·1RM·정체 감지는 **안 쓴다**(맨몸의 PR은 횟수로).
//  · 어시스트는 적은 무게를 체중에서 뺀다 — 볼륨뿐 아니라 과부하·워밍업·드롭의 방향이 전부 뒤집힌다.
//  · PR·1RM·그래프·정체는 **핀 무게를 무게로 읽지 않는다**(횟수로) — 안 그러면 보조를 줄일수록 숫자가 내려간다.
import { tab, text, wait, ago, openEx, openAllEx, addWorkout } from './lib.mjs';

export default async function (t) {
  const page = await t.open();
  const ev = (fn, ...a) => page.evaluate(fn, ...a);

  // ── 비율표: 근거가 있는 값만, 근거 없는 운동은 0 ──
  // (값이 바뀌면 지난 기록의 볼륨·부위별 그래프·주간 목표가 달라진다 — 논문 근거 없이 고치지 말 것)
  t.eq(await ev(() => ['풀업', '턱걸이', '친업', '딥스', '어시스트풀업', '어시스트딥스', '핸드스탠드푸시업',
    '피스톨스쿼트', '스텝업', '스플릿스쿼트', '불가리안스쿼트', '워킹런지', '맨몸스쿼트', '에어스쿼트',
    '디클라인푸시업', '푸시업', '팔굽혀펴기', '와이드푸시업', '인버티드로우', '인클라인푸시업', '니푸시업'].map(bwRatio)),
    [1, 1, 1, 1, 1, 1, 1, 0.885, 0.885, 0.85, 0.85, 0.85, 0.77, 0.77, 0.7, 0.64, 0.64, 0.64, 0.61, 0.55, 0.49],
    '비율표 값 (다른 이름으로 적어도 같은 비율)');
  t.eq(await ev(() => ['크런치', '싯업', '레그레이즈', '플랭크', '스쿼트', '바벨스쿼트', '데드리프트', '런지',
    '카프레이즈', '파이크푸시업', '벤치딥스', '시시스쿼트', '글루트브릿지', '월싯', '벤치프레스'].map(bwRatio)),
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    '코어(비율이 성립 안 함)·바벨(이미 볼륨이 있음)·근거 없는 운동은 0');
  t.eq(await ev(() => [...BW_LOAD.keys()].filter((k) => !EX_INFO.has(k))), [], '비율표의 모든 키가 운동 목록에 있음');
  t.eq(await ev(() => ['어시스트풀업', '어시스티드풀업', '풀업머신', '어시스트딥스', '어시스티드딥스', '풀업', '딥스', '벤치프레스'].map(isAssist)),
    [true, true, true, true, true, false, false, false],
    "보조 판별 ('어시스트'로 찾으면 '어시스티드'가 안 걸린다 — 티 ≠ 트)");

  // ── 볼륨: 체중 × 비율 ──
  await ev((d) => {
    state.days[d] = { meals: [], note: '', weight: 80, workouts: [
      { id: 'a', name: '풀업', sets: [{ weight: null, reps: 10, done: true }, { weight: null, reps: 8, done: true }] },
      { id: 'b', name: '푸시업', sets: [{ weight: null, reps: 20, done: true }] },
      { id: 'c', name: '크런치', sets: [{ weight: null, reps: 30, done: true }] },
    ] };
    currentDate = d; save(); render();
  }, ago(1));
  const vols = await ev((d) => state.days[d].workouts.map((w) => volumeOf(w, d)), ago(1));
  t.eq(vols, [1440, 1024, 0], '풀업 1,440kg(80×18) · 푸시업 1,024kg(80×0.64×20) · 크런치는 0 (비율 없음)');
  t.eq(await ev((d) => volumeOf(state.days[d].workouts[0], d), ago(1)), 1440, '풀업 10+8회 × 체중 80kg');

  // 디핑벨트·조끼는 더한다
  await ev((d) => { state.days[d].workouts[0].sets[0].weight = 10; save(); }, ago(1));
  t.eq(await ev((d) => volumeOf(state.days[d].workouts[0], d), ago(1)), 1540, '적은 무게는 체중에 더한다 (디핑벨트)');
  await ev((d) => { state.days[d].workouts[0].sets[0].weight = null; save(); }, ago(1));

  // ── 과거 볼륨은 그때 체중으로 (소모 칼로리와 같은 규칙) ──
  await ev(([old, recent]) => {
    state.days[old] = { meals: [], note: '', weight: 60,
      workouts: [{ id: 'z', name: '풀업', sets: [{ weight: null, reps: 10, done: true }] }] };
    state.days[recent].weight = 80;
    save();
  }, [ago(100), ago(1)]);
  t.eq(await ev((old) => volumeOf(state.days[old].workouts[0], old), ago(100)), 600, '100일 전 볼륨은 그때 체중 60kg으로');
  t.eq(await ev(() => bwBase('풀업', todayStr())), 80, '체중을 안 적은 날은 그 전 마지막 체중으로 센다');

  // 체중을 한 번도 안 적으면 소모 칼로리와 같은 기본값(70kg)
  const p2 = await t.open();
  await p2.evaluate(() => { currentDate = todayStr(); });
  t.eq(await p2.evaluate(() => bwBase('풀업')), 70, '체중을 안 적었으면 기본 70kg (소모 칼로리와 같은 규칙)');

  // ── PR·1RM·정체는 체중을 안 쓴다 (맨몸은 횟수로) ──
  t.eq(await ev(() => { const pb = personalBest('풀업'); return [pb.reps, pb.weight, pb.rm]; }), [10, 0, 0],
    '맨몸 풀업의 최고 기록은 횟수 (체중이 1RM으로 들어가지 않는다)');
  t.eq(await ev(() => liftHistory('풀업').length), 0, '맨몸 운동은 1RM 그래프에 안 나온다');
  t.eq(await ev(() => plateauTip('풀업')), null, '정체 감지도 맨몸은 안 본다');

  // ── 운동 상세: 맨몸은 body 모드 그대로 (볼륨이 생겨도 "최고 1RM 0kg"이 뜨면 안 된다) ──
  t.eq(await ev(() => exSheetMode('풀업', exerciseLog('풀업'))), 'body', '맨몸 풀업은 body 모드');
  t.eq(await ev(() => exSheetMode('벤치프레스', [{ date: todayStr(), w: { name: '벤치프레스', sets: [{ weight: 80, reps: 5, done: true }] } }])), 'lift',
    '무게를 적은 운동은 lift 모드');
  await ev(() => openExSheet('풀업'));
  await wait(page, 80);
  const sheet = await text(page, '#exSheetBody');
  t.ok(sheet.includes('최고 횟수'), '머리 숫자는 최고 횟수');
  t.ok(sheet.includes('총 볼륨'), '맨몸 운동 상세 타일에 총 볼륨이 보임 (이 기능으로 생긴 숫자)');
  await ev(() => closeExSheet());

  // ── 요약·달력에 들어간다 ──
  await ev((d) => { currentDate = d; render(); }, ago(1));
  t.ok((await text(page, '#workoutSummary')).includes('볼륨'), '운동 탭 요약에 볼륨이 나온다 (예전엔 맨몸만 한 날 0이라 안 떴다)');
  t.ok(await ev((d) => partVolumeBuckets('등', 7, d).some((b) => b.value > 0), ago(1)),
    '부위별 볼륨 그래프에 맨몸 등 운동이 들어간다 (주간 목표가 작동하게)');

  // ── 어시스트: 핀 무게를 체중에서 뺀다 ──
  await ev((d) => {
    state.days[d].workouts = [{ id: 'm', name: '어시스트풀업', sets: [{ weight: 30, reps: 10, done: true }] }];
    save(); render();
  }, ago(1));
  t.eq(await ev((d) => volumeOf(state.days[d].workouts[0], d), ago(1)), 500, '보조 30kg → (80 − 30) × 10 = 500kg');
  await ev((d) => { state.days[d].workouts[0].sets[0].weight = 20; save(); }, ago(1));
  t.eq(await ev((d) => volumeOf(state.days[d].workouts[0], d), ago(1)), 600, '보조를 20kg으로 줄이면 볼륨이 오른다 (실력이 늘면 숫자가 오른다)');
  await ev((d) => { state.days[d].workouts[0].sets[0].weight = 200; save(); }, ago(1));
  t.eq(await ev((d) => volumeOf(state.days[d].workouts[0], d), ago(1)), 0, '보조가 체중보다 커도 음수가 되지 않는다');
  // 볼륨은 kg 단위로 반올림한다 (체중 × 비율은 51.2kg 같은 값 — 요약에 "5,145.6 kg"이 뜨면 안 된다)
  t.eq(await ev(() => Number.isInteger(volumeOf({ name: '푸시업', sets: [{ weight: null, reps: 7, done: true }] }, todayStr()))), true,
    '볼륨은 늘 정수 kg');
  t.eq(await ev(() => loadOf('어시스트풀업', null, todayStr())), 80, '보조를 비우면 맨몸 = 체중 전체');

  // ── 어시스트의 방향: 과부하 제안은 보조를 "줄여" ──
  await ev(([d1, d2]) => {
    state.days = {};
    state.days[d1] = { meals: [], note: '', weight: 80, workouts: [{ id: 'm', name: '어시스트풀업',
      sets: [{ weight: 30, reps: 8, done: true }, { weight: 30, reps: 8, done: true }, { weight: 30, reps: 9, done: true }] }] };
    state.days[d2] = { meals: [], note: '', weight: 80, workouts: [{ id: 'p', name: '풀업',
      sets: [{ weight: 10, reps: 8, done: true }, { weight: 10, reps: 8, done: true }] }] };
    currentDate = todayStr(); save(); render();
  }, [ago(3), ago(2)]);
  const at = await ev(() => overloadTip('어시스트풀업'));
  t.eq([at?.kind, at?.from, at?.to, !!at?.assist], ['weight', 30, 27.5, true], '보조는 핀을 −2.5kg (내리는 것이 올리는 것)');
  t.ok((await ev((x) => overloadText(x), at)).includes('보조를 27.5kg로 줄여'), '제안 문구도 "줄여" (올리라고 하면 더 쉽게 하라는 말이 된다)');
  const nt = await ev(() => overloadTip('풀업'));
  t.eq([nt?.from, nt?.to, !!nt?.assist], [10, 12.5, false], '보조가 아닌 운동은 그대로 올린다');
  t.eq(await ev(() => setsLikeLast('어시스트풀업', 3, null, { progress: true }).map((s) => s.weight)), [27.5, 27.5, 27.5],
    '지난번대로 채울 때도 보조를 줄여 둔다');
  t.eq(await ev(() => setsLikeLast('풀업', 2, null, { progress: true }).map((s) => s.weight)), [12.5, 12.5], '풀업은 올린다');
  // 보조 0에서 더 내릴 곳은 없다 → 횟수를 올리라고 한다
  await ev((d) => { state.days[d].workouts[0].sets.forEach((s) => { s.weight = 0; }); save(); }, ago(3));
  t.eq(await ev(() => overloadTip('어시스트풀업')?.kind), 'reps', '보조 0(맨몸)이면 횟수를 올리라고 한다');
  await ev((d) => { state.days[d].workouts[0].sets.forEach((s) => { s.weight = 2.5; }); save(); }, ago(3));
  t.eq(await ev(() => overloadTip('어시스트풀업')?.to), 0, '보조가 한 단위 이하면 "보조 없이"(0)');
  t.ok((await ev(() => overloadText(overloadTip('어시스트풀업')))).includes('보조 없이'), '0일 때 문구');

  // ── 어시스트의 방향: 워밍업·드롭도 핀을 더 꽂는 쪽 ──
  t.eq(await ev(() => warmupRamp('어시스트풀업', 20).map((s) => [s.weight, s.reps])), [[50, 10], [35, 5]],
    '워밍업 자동: 부하 50%·75% → 핀 50kg·35kg (핀이 줄어들며 무거워진다)');
  t.eq(await ev(() => warmupRamp('풀업', 20).map((s) => s.weight)), [10, 15], '보조가 아니면 무게가 늘어나는 그대로');
  t.eq(await ev(() => warmupRamp('어시스트풀업', 0).map((s) => s.weight)), [40, 20],
    '보조 기구는 핀 0(맨몸)에서도 워밍업을 짠다');
  t.eq(await ev(() => nextDrop({ weight: 20, reps: 8 }, '어시스트풀업')), { weight: 32.5, reps: 8 },
    '드롭: 부하의 80% → 핀을 20 → 32.5kg로 올린다 (가벼워진다)');
  t.eq(await ev(() => nextDrop({ weight: 100, reps: 8 }, '벤치프레스').weight), 80, '보조가 아니면 무게의 80%');
  t.eq(await ev(() => nextWarmup({ name: '어시스트풀업', sets: [{ weight: 20, reps: 8 }] }).weight), 50,
    '+ 워밍업: 부하의 절반 → 핀 (80+20)/2 = 50kg');

  // ── 화면: 근거 한 줄과 "보조" placeholder ──
  await tab(page, 'now');
  await page.fill('#exName', '푸시업');
  await wait(page, 120);
  t.ok((await text(page, '#exHint')).includes('64%'), '폼 안내에 체중 비율 한 줄 (그때그때 달라지는 값)');
  t.eq(await page.getAttribute('[data-ps="0:weight"]', 'placeholder'), '맨몸', '보통 운동은 "맨몸"');
  await page.fill('#exName', '어시스트풀업');
  await wait(page, 120);
  const hint = await text(page, '#exHint');
  t.ok(hint.includes('보조 무게') && hint.includes('빼서'), '보조 기구는 적는 법을 알려 준다');
  t.eq(await page.getAttribute('[data-ps="0:weight"]', 'placeholder'), '보조', '보조 기구는 칸 placeholder가 "보조"');
  t.ok(await ev(() => HELP.some(([, body]) => body.includes('체중의 일정 비율') && body.includes('어시스트'))),
    '안내는 도움말에 있다 (화면에 설명을 적지 않는다)');

  // ── 어시스트의 방향: PR·1RM·그래프·정체도 뒤집혀야 한다 (적은 숫자는 "덜어 준 무게"다) ──
  // 2026-12-04에 찾은 결함: 볼륨·과부하·워밍업·드롭만 뒤집어서, 보조를 40→10kg로 줄이면(= 세졌으면)
  // 1RM 그래프가 51→13으로 내려가고 정리 글이 "정체 (1RM 3번 연속 제자리)"라고 말했다.
  t.eq(await ev(() => ['어시스트풀업', '어시스트딥스', '밴드풀업', '풀업', '푸시업', '벤치프레스', '러닝머신'].map(isOwnLoad)),
    [false, false, false, true, true, true, true], '적은 무게가 부하인 운동 가리기 (어시스트만 아니다)');
  t.eq(await ev(() => [prWeight('어시스트풀업', { weight: 30 }), prWeight('풀업', { weight: 30 }), prWeight('어시스트풀업', {})]),
    [0, 30, 0], 'PR 계산용 무게: 어시스트는 0 (그러면 기존 "맨몸은 횟수로" 갈래를 탄다)');

  const p4 = await t.open();
  const ev4 = (fn, ...a) => p4.evaluate(fn, ...a);
  await ev4(([a, b, c, d]) => {
    const mk = (id, pin) => ({ id, name: '어시스트풀업', sets: [
      { weight: pin, reps: 8, done: true }, { weight: pin, reps: 8, done: true }, { weight: pin, reps: 8, done: true }] });
    [[a, 40], [b, 30], [c, 20], [d, 10]].forEach(([dt, pin], i) => {
      state.days[dt] = { meals: [], note: '', weight: 80, workouts: [mk('a' + i, pin)] };
    });
    currentDate = d; save(); render();
  }, [ago(30), ago(20), ago(10), ago(0)]);

  t.eq(await ev4(() => exSheetMode('어시스트풀업', exerciseLog('어시스트풀업'))), 'body',
    '어시스트는 body 모드 (핀 무게로 1RM을 내면 거꾸로다)');
  t.eq(await ev4(() => { const pb = personalBest('어시스트풀업'); return [pb.reps, pb.weight, pb.rm]; }), [8, 0, 0],
    '어시스트의 최고 기록은 횟수 (핀 무게가 1RM으로 들어가지 않는다)');
  t.eq(await ev4(() => liftHistory('어시스트풀업')), [], '어시스트는 1RM 그래프에 안 나온다 (유산소와 같은 취급)');
  // 보고 있는 날 뒤에서 봐야 네 번이 다 들어간다 (plateauTip은 before보다 앞선 기록만 본다)
  t.eq(await ev4(() => plateauTip('어시스트풀업', shiftDate(currentDate, 1))), null,
    '보조를 40→10kg로 줄인 것이 "정체"로 잡히지 않는다');
  t.ok(await ev4(() => { openChartSheet('lift'); const ns = [...$('#liftPick').options].map((o) => o.value); closeChartSheet('lift'); return !ns.includes('어시스트풀업'); }),
    '1RM 그래프 운동 고르기에서 어시스트를 뺀다 (빈 그래프가 뜨지 않게)');

  await openAllEx(p4);
  const aCard = await p4.textContent('#workoutList');
  t.ok(aCard.includes('최고 8회'), '카드의 최고 기록은 "최고 8회" (예전엔 "최고 40kg × 8회 (1RM 51kg)")');
  t.ok(!aCard.includes('1RM'), '카드에 1RM을 적지 않는다 (보조를 줄이면 내려가는 숫자였다)');
  await ev4(() => openExSheet('어시스트풀업'));
  await wait(p4, 100);
  const aSheet = await text(p4, '#exSheetBody');
  t.ok(aSheet.includes('최고 횟수') && !aSheet.includes('최고 1RM'), '운동 상세 머리도 횟수');
  t.ok(aSheet.includes('총 볼륨'), '진전이 보이는 자리는 총 볼륨 (960 → 1,680kg으로 오른다)');
  await ev4(() => closeExSheet());

  const rpt = await ev4(() => recordText());
  t.ok(!rpt.includes('정체'), '정리 글에 정체 경고가 없다 (Claude가 읽는 문서다)');
  t.ok(rpt.includes('최고 8회') && !rpt.includes('맨몸×8'), '정리 글의 최고는 "8회" — 보조받은 세트를 "맨몸"이라 쓰면 거짓이다');
  t.ok(rpt.includes('10×8'), '그 날 핀 무게는 날짜별 줄에 그대로 남는다 (40 → 10kg이 보여야 한다)');
  t.eq(await ev4((d) => shareCardData(d).exercises[0].best, ago(0)), '8회', '오운완 카드도 횟수');
  // 볼륨은 그대로 (이 수정이 볼륨 방향을 건드리지 않았다)
  t.eq(await ev4((d) => volumeOf(state.days[d].workouts[0], d), ago(0)), 1680, '볼륨은 그대로 (80 − 10) × 24');
  t.eq(await ev4((d) => volumeOf(state.days[d].workouts[0], d), ago(30)), 960, '보조가 많던 날은 더 낮다');

  // ── 비율표에 없는 '어시스' 이름은 **일반 운동으로 한결같이** 다룬다 (2026-12-04에 찾은 결함) ──
  // 예전엔 isAssist만 참이라 방향이 반쪽만 뒤집혔다: 볼륨·워밍업·드롭은 핀을 든 무게로 세면서
  // 과부하 제안만 "보조를 줄여 봐요"라고 말해 한 화면에서 방향이 엇갈렸다.
  // 체중을 모르면(비율표에 없으면) 뺄 수가 없으니, 뒤집는 곳 전부가 isAssistLoad 하나를 본다.
  t.eq(await ev(() => ['어시스트풀업', '어시스트딥스', '밴드풀업', '풀업어시스트', '머신어시스트딥스', '어시스트친업', '풀업'].map(isAssistLoad)),
    [true, true, true, false, false, false, false], '비율표에 있는 어시스트만 "보조 무게"로 본다');
  const p5 = await t.open();
  const ev5 = (fn, ...a) => p5.evaluate(fn, ...a);
  const dir = await ev5((ns) => {
    const d = currentDate;
    state.days[d] = { meals: [], note: '', weight: 80, workouts: ns.map((n, i) => ({ id: 'x' + i, name: n,
      sets: [{ weight: 20, reps: 10, done: true }, { weight: 20, reps: 10, done: true }] })) };
    save();
    return ns.map((n, i) => ({ n,
      vol: volumeOf(state.days[d].workouts[i], d),
      warmup: nextWarmup(state.days[d].workouts[i]).weight,
      drop: nextDrop({ weight: 20, reps: 10 }, n).weight,
      ph: setRowsHtml([{ weight: null, reps: 10 }], { key: '', w: 'a', v: 'b', d: 'c', dv: 'e', dx: 'f', name: n }).includes('placeholder="보조"') }));
  }, ['어시스트풀업', '풀업어시스트']);
  t.eq(dir[0], { n: '어시스트풀업', vol: 1200, warmup: 50, drop: 32.5, ph: true },
    '비율표에 있는 어시스트: (80−20)×20 = 1,200kg · 워밍업·드롭은 핀을 올려 가볍게 · 칸은 "보조"');
  t.eq(dir[1], { n: '풀업어시스트', vol: 400, warmup: 10, drop: 15, ph: false },
    '비율표에 없는 이름: 일반 운동 그대로 (20×20 = 400kg · 워밍업·드롭은 무게의 절반·80% · 칸은 "맨몸")');
  // 과부하 제안도 같은 판별을 쓴다 — 예전엔 여기만 뒤집혀서 "보조를 줄여 봐요"라고 했다
  await ev5(([d, n]) => {
    state.days = {};
    state.days[d] = { meals: [], note: '', weight: 80, workouts: [{ id: 'q', name: n,
      sets: [{ weight: 20, reps: 10, done: true }, { weight: 20, reps: 10, done: true }] }] };
    currentDate = todayStr(); save();
  }, [ago(3), '풀업어시스트']);
  const ut = await ev5(() => overloadTip('풀업어시스트'));
  t.eq([ut?.to, !!ut?.assist], [22.5, false], '비율표에 없는 이름은 무게를 올리라고 한다 (볼륨 계산과 같은 방향)');

  // ── 끝에서 끝까지: 폼으로 넣은 맨몸 운동이 카드 볼륨에 보인다 ──
  const p3 = await t.open();
  await p3.evaluate(() => { state.days[todayStr()] = state.days[todayStr()] || { meals: [], note: '', workouts: [] };
    state.days[todayStr()].weight = 70; save(); render(); });
  await addWorkout(p3, '푸시업', { sets: 2, weight: null, reps: 20 });
  await openEx(p3, 0);
  t.ok((await p3.textContent('#workoutList')).includes('1,792'), '카드 통계에 볼륨 1,792kg (70 × 0.64 × 40)');
}
