// 식판 스캔: 사진 한 장에서 음식 여러 개. 한 사진을 여러 식단 줄이 나눠 가질 때의 처리와
// 검토 화면(#scanSheet) · 톡 쳐서 넣기 · 넣은 줄의 크롭 배우기.
// 가짜 엔진·사진 만들기는 vision.test.mjs와 같은 것을 쓴다 (실제 모델 50MB를 받지 않는다).
import { tab } from './lib.mjs';
import { fake, pickPhoto, untilVectors, vectors, RED } from './vision.test.mjs';

export default async function (t) {
  // ── 한 사진을 여러 줄이 나눠 가질 때 ──
  const page = await t.open({ init: { fn: fake } });
  await tab(page, 'meals');
  await page.evaluate(() => {
    day().meals.push({ id: 'm1', type: '점심', name: '제육볶음', amount: '1인분', kcal: 420, photo: 'p1', box: [0.1, 0.1, 0.3, 0.3] });
    day().meals.push({ id: 'm2', type: '점심', name: '깍두기', amount: '1인분', kcal: 30, photo: 'p1', box: [0.5, 0.1, 0.3, 0.3] });
    save(); render();
  });
  t.eq(await page.evaluate(() => photoStillUsed('p1', 'm1')), true, '한 줄을 빼도 다른 줄이 그 사진을 쓴다');
  t.eq(await page.evaluate(() => photoStillUsed('p1', null)), true, '다른 줄을 빼지 않으면 그 사진은 쓰이는 중');
  t.eq(await page.evaluate(() => photoStillUsed('없는사진', 'm1')), false, '아무도 안 쓰는 사진은 거짓');
  await page.click('[data-del-meal="m1"]');
  t.eq(await page.evaluate(() => photosToDrop), [], '남은 줄이 쓰는 사진은 버리지 않는다');
  t.eq(await page.evaluate(() => [...labeledCrops().keys()]), ['p1#m2'], '여러 줄이 나눠 가진 사진은 통째로 배우지 않는다');
  await page.click('[data-del-meal="m2"]');
  t.eq(await page.evaluate(() => photosToDrop), ['p1'], '마지막 줄을 지우면 사진도 버린다');
  t.eq(await page.evaluate(() => safeDay({ meals: [{ id: 'a', box: [0, 0, 1, 1] }, { id: 'b', box: [0, 0, 'x', 1] }, { id: 'c', box: [0, 0, 1] }] }).meals.map((m) => m.box)),
    [[0, 0, 1, 1], undefined, undefined], '망가진 상자는 버린다');
  t.eq(await page.evaluate(() => safeDay({ meals: [{ id: 'a', box: [0, 0, 1, 1.5] }, { id: 'b', box: 'x' }] }).meals.map((m) => m.box)),
    [undefined, undefined], '0~1을 벗어난 상자도 버린다');

  // 사진 하나에 줄 하나면 사진 id 그대로 (지금까지 배운 벡터를 그대로 쓴다)
  await page.evaluate(() => {
    day().meals.push({ id: 'm3', type: '점심', name: '김치찌개', amount: '1인분', kcal: 300, photo: 'p9' });
    save(); render();
  });
  t.eq(await page.evaluate(() => [...labeledCrops().keys()]), ['p9'], '줄이 하나면 사진 통째로 배운다');
  t.eq(await page.evaluate(() => labeledCrops().get('p9')), '김치찌개', '이름은 그 줄의 이름');

  // ── 검토 화면: 넣기를 누를 때까지 기록을 건드리지 않는다 ──
  const B = await t.open({ init: { fn: fake } });
  await tab(B, 'meals');
  const boxes = [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.4, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.05, y: 0.5, w: 0.3, h: 0.3 }];
  await B.evaluate((b) => startScan('p1', b), boxes);
  t.ok(await B.locator('#scanSheet').isVisible(), '상자가 여럿이면 검토 화면이 뜬다');
  t.eq(await B.evaluate(() => day().meals.length), 0, '넣기 전에는 기록을 건드리지 않는다');
  t.eq(await B.locator('#scanSheet .scan-row').count(), 3, '상자마다 한 줄');
  t.eq(await B.evaluate(() => layers.at(-1)), 'scan', '전체 화면 창으로 열린다 (뒤로가기로 닫히게)');

  await B.click('[data-scan-del="1"]');
  t.eq(await B.locator('#scanSheet .scan-row').count(), 2, '✕로 뺀 줄은 사라진다');
  await B.evaluate(() => { scan.rows[0].name = '제육볶음'; scan.rows[1].name = ''; renderScan(); });
  await B.click('#scanAdd');
  t.eq(await B.evaluate(() => day().meals.map((m) => m.name)), ['제육볶음'], '이름이 빈 줄은 안 들어간다');
  t.ok(await B.locator('#scanSheet').isHidden(), '넣으면 창이 닫힌다');
  t.eq(await B.evaluate(() => day().meals[0].type), await B.inputValue('#mealType'), '끼니는 폼의 끼니를 따른다');
  t.eq(await B.evaluate(() => day().meals[0].kcal), await B.evaluate(() => estimateKcal('제육볶음', '1인분').kcal), '칼로리는 표에서 다시 낸다');
  t.eq(await B.evaluate(() => day().meals[0].box), [0.05, 0.05, 0.3, 0.3], '어디서 온 음식인지 상자를 남긴다');
  t.eq(await B.evaluate(() => day().meals[0].photo), 'p1', '사진도 줄마다 붙는다');
  await B.click('#undoBtn');
  t.eq(await B.evaluate(() => day().meals.length), 0, '되돌리기 한 번으로 넣은 것이 전부 사라진다');

  // 스와이프로 날짜가 바뀌는 앱이다 — 넣기는 열 때의 날짜에 들어가야 한다
  const before = await B.evaluate(() => currentDate);
  await B.evaluate((b) => startScan('p2', b), boxes.slice(0, 2));
  await B.evaluate(() => { scan.rows.forEach((r) => { r.name = '김치'; }); goToDate(shiftDate(currentDate, -1)); });
  await B.click('#scanAdd');
  t.eq(await B.evaluate((d) => state.days[d].meals.length, before), 2, '열 때 보던 날짜에 들어간다');
  t.eq(await B.evaluate(() => day().meals.length), 0, '넘어간 날짜에는 안 들어간다');
  t.noErrors(B);

  // ── 톡 쳐서 넣기: 검출기가 놓친 반찬을 메운다 ──
  const C = await t.open({ init: { fn: fake } });
  await tab(C, 'meals');
  await pickPhoto(C, RED);                       // 사진을 IndexedDB에 넣는다 (잘라 알아보려면 실제 사진이 필요하다)
  await C.waitForFunction(() => pendingPhoto);   // 사진을 줄이고 담는 동안 기다린다
  const photo = await C.evaluate(() => pendingPhoto);
  await C.evaluate((p) => startScan(p, [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.4, y: 0.05, w: 0.3, h: 0.3 }]), photo);
  const calls = await C.evaluate(() => FAKE_VISION.calls);
  t.ok(calls >= 2, '상자마다 잘라서 알아본다');
  await C.evaluate(() => scanTap(0.5, 0.8));
  await C.waitForFunction(() => scan.rows.length === 3);
  t.eq(await C.locator('#scanSheet .scan-row').count(), 3, '사진을 톡 치면 줄이 하나 는다');
  t.ok(await C.evaluate((c) => FAKE_VISION.calls > c, calls), '톡 친 자리를 잘라 알아본다');
  t.ok(await C.evaluate(() => {
    const [a, b] = [scan.rows[1].box, scan.rows[2].box];
    return a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1];
  }), '새 상자는 있던 상자와 안 겹친다');
  t.ok(await C.evaluate(() => scan.rows[2].box.every((v) => v >= 0 && v <= 1) && scan.rows[2].box[0] + scan.rows[2].box[2] <= 1), '사진 밖으로 나가지 않는다');
  // 있는 상자 안을 치면(한 칸에 음식이 둘일 때) 최소 크기로 넣는다
  await C.evaluate(() => scanTap(0.2, 0.2));
  await C.waitForFunction(() => scan.rows.length === 4);
  t.ok(await C.evaluate(() => {
    const b = scan.rows[3].box;
    return b[2] < 0.2 && b[3] < 0.2 && b[0] <= 0.2 && b[0] + b[2] >= 0.2 && b[1] <= 0.2 && b[1] + b[3] >= 0.2;
  }), '있는 상자 안을 치면 작게 넣는다 (한 칸에 음식이 둘일 수 있다)');

  // 모서리 손잡이로 상자 키우기
  const box0 = await C.evaluate(() => scan.rows[2].box.slice());
  const grip = C.locator('[data-scan-mark="2"] [data-scan-h="se"]');
  const bb = await grip.boundingBox();
  await C.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await C.mouse.down();
  await C.mouse.move(bb.x + bb.width / 2 + 25, bb.y + bb.height / 2 + 25, { steps: 4 });
  await C.mouse.up();
  const after = await C.evaluate(() => scan.rows[2].box.slice());
  t.ok(after[2] > box0[2] && after[3] > box0[3], '모서리를 끌면 상자가 커진다');
  t.eq([after[0], after[1]], [box0[0], box0[1]], '오른쪽 아래를 끌면 왼쪽 위는 그대로');
  t.noErrors(C);

  // ── 넣은 줄의 크롭을 배운다 (쓸수록 내 식판에 맞게) ──
  const D = await t.open({ init: { fn: fake } });
  await tab(D, 'meals');
  // 이름을 적어 두고 사진을 고르면 알아보기(=사진 통째로 배우기)가 돌지 않는다. 실제 식판 흐름(Task 8)과 같은 상태
  await D.fill('#foodName', '제육볶음');
  await pickPhoto(D, RED);
  await D.waitForFunction(() => pendingPhoto);
  await D.fill('#foodName', '');
  const tray = await D.evaluate(() => pendingPhoto);
  await D.evaluate(() => saveUi({ vision: 'on' }));           // 모델 쓰기에 동의한 기기
  await D.evaluate((p) => startScan(p, [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]), tray);
  await D.evaluate(() => { scan.rows[0].name = '제육볶음'; scan.rows[1].name = '깍두기'; renderScan(); });
  await D.click('#scanAdd');
  const ids = await D.evaluate(() => day().meals.map((m) => m.id));
  t.eq(ids.length, 2, '두 줄이 들어갔다');
  t.ok(await untilVectors(D, (k) => ids.every((id) => k.includes(`${tray}#${id}`))), '넣은 줄마다 그 상자를 배운다');
  t.ok(!(await vectors(D)).includes(tray), '식판 전체는 배우지 않는다');
  t.eq(await D.evaluate(() => [...labeledCrops().keys()].sort()), ids.map((id) => `${tray}#${id}`).sort(), '배운 상자가 다음 사진의 예시가 된다');
  await D.evaluate((p) => deletePhoto(p), tray);
  t.eq(await vectors(D), [], '사진을 지우면 그 사진의 크롭 벡터도 전부 사라진다');
  t.noErrors(D);
}
