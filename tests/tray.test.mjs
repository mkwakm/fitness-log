// 식판 스캔: 사진 한 장에서 음식 여러 개. 한 사진을 여러 식단 줄이 나눠 가질 때의 처리와
// 검토 화면(#scanSheet) · 톡 쳐서 넣기 · 넣은 줄의 크롭 배우기.
// 가짜 엔진·사진 만들기는 vision.test.mjs와 같은 것을 쓴다 (실제 모델 50MB를 받지 않는다).
import { tab } from './lib.mjs';
import { fake, pickPhoto, until, untilVectors, vectors, RED, GREEN, YELLOW } from './vision.test.mjs';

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
  // **손가락으로 친다** — scanTap()을 직접 부르면 상자 표시가 사진을 덮고 있어도 통과해 버린다 (실제로 그랬다)
  const tapPic = async (page, fx, fy) => {
    const bb = await page.locator('#scanImg').boundingBox();
    await page.mouse.click(bb.x + bb.width * fx, bb.y + bb.height * fy);
  };
  await tapPic(C, 0.5, 0.8);
  await C.waitForFunction(() => scan.rows.length === 3);
  t.eq(await C.locator('#scanSheet .scan-row').count(), 3, '사진을 톡 치면 줄이 하나 는다');
  // 자르기(cropPhoto)가 비동기라 줄이 는 뒤에도 한 박자 늦게 돈다
  await C.waitForFunction((c) => FAKE_VISION.calls > c, calls, { timeout: 5000 }).catch(() => {});
  t.ok(await C.evaluate((c) => FAKE_VISION.calls > c, calls), '톡 친 자리를 잘라 알아본다');
  t.ok(await C.evaluate(() => {
    const [a, b] = [scan.rows[1].box, scan.rows[2].box];
    return a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1];
  }), '새 상자는 있던 상자와 안 겹친다');
  t.ok(await C.evaluate(() => scan.rows[2].box.every((v) => v >= 0 && v <= 1) && scan.rows[2].box[0] + scan.rows[2].box[2] <= 1), '사진 밖으로 나가지 않는다');
  // 있는 상자 안을 치면(한 칸에 음식이 둘일 때) 최소 크기로 넣는다
  t.eq(await C.evaluate(() => {                 // 상자 1(0.05~0.35) 안, 번호 배지에서 먼 자리
    const bb = $('#scanImg').getBoundingClientRect();
    const el = document.elementFromPoint(bb.left + bb.width * 0.3, bb.top + bb.height * 0.3);
    return el.id || el.className;
  }), 'scanImg', '상자 안을 눌러도 사진이 받는다 (상자 테두리가 손가락을 가로채지 않는다)');
  await tapPic(C, 0.2, 0.2);
  await C.waitForFunction(() => scan.rows.length === 4);
  t.ok(await C.evaluate(() => {
    const b = scan.rows[3].box;
    return b[2] < 0.2 && b[3] < 0.2 && b[0] <= 0.2 && b[0] + b[2] >= 0.2 && b[1] <= 0.2 && b[1] + b[3] >= 0.2;
  }), '있는 상자 안을 치면 작게 넣는다 (한 칸에 음식이 둘일 수 있다)');
  const rows0 = await C.evaluate(() => scan.rows.length);
  await C.locator('[data-scan-no="0"]').click();
  t.eq(await C.evaluate(() => scanOpen), 0, '상자 번호를 누르면 그 줄이 열린다');
  t.eq(await C.evaluate(() => scan.rows.length), rows0, '번호를 눌러도 상자가 늘지 않는다');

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
  // 다른 기기로 옮기거나 모델을 다시 켜면 learnBacklog가 되살려야 한다 (벡터는 안 따라오고 기록과 사진만 온다)
  await D.evaluate((p) => dropVectors(p), tray);
  t.eq(await vectors(D), [], '벡터만 지운 상태 (기록과 사진은 그대로)');
  await D.evaluate(() => learnBacklog());
  t.ok(await untilVectors(D, (k) => ids.every((id) => k.includes(`${tray}#${id}`))),
    '다른 기기에서도 상자 예시가 되살아난다 (learnBacklog가 크롭 키를 건너뛰지 않는다)');
  await D.evaluate((p) => deletePhoto(p), tray);
  t.eq(await vectors(D), [], '사진을 지우면 그 사진의 크롭 벡터도 전부 사라진다');

  // 검토 화면을 ✕로 닫고 이름 하나만 적어 넣어도, 식판 통째를 그 음식으로 배우면 안 된다
  await D.fill('#foodName', '제육볶음');        // 이름이 있으면 고르는 순간 알아보기가 안 돈다 (위와 같은 이유)
  await pickPhoto(D, RED);
  await D.waitForFunction(() => pendingPhoto);
  await D.fill('#foodName', '');
  const tray2 = await D.evaluate(() => pendingPhoto);
  await D.evaluate((p) => startScan(p, [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]), tray2);
  await D.click('#scanClose');
  t.eq(await D.evaluate(() => $('#scanSheet').hidden), true, '✕로 닫힌다');
  await D.fill('#foodName', '제육볶음');
  await D.fill('#foodAmount', '1인분');
  await D.click('#mealForm button[type="submit"]');
  t.ok(!(await untilVectors(D, (k) => k.includes(tray2), 1200)),
    '검토를 그만둔 식판 사진은 통째로 안 배운다 (여러 음식이 한 음식으로 뭉개진다)');

  // 칼로리를 손으로 적었으면 양을 고쳐도 안 덮는다 (앱 전체 규칙: 직접 고친 칼로리가 이긴다)
  await D.evaluate((p) => startScan(p, [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]), tray2);
  await D.evaluate(() => { scan.rows[0].name = '부대찌개'; renderScan(); scanOpen = null; renderScan(); });
  await D.fill('[data-scan-kcal="0"]', '500');
  await D.fill('[data-scan-amount="0"]', '2그릇');
  t.eq(await D.evaluate(() => scan.rows[0].kcal), 500, '직접 적은 칼로리는 양을 고쳐도 그대로');
  await D.fill('[data-scan-kcal="0"]', '');
  await D.fill('[data-scan-amount="0"]', '1그릇');
  t.ok(await D.evaluate(() => scan.rows[0].kcal > 0), '칼로리를 비우면 다시 자동으로 센다');
  await D.evaluate(() => closeScan());
  t.noErrors(D);

  // detect.js 자체가 안 읽힌 기기(옛 서비스워커 캐시)에서도 한 장짜리 흐름은 돌아야 한다
  const N = await t.open({ init: { fn: fake } });
  await tab(N, 'meals');
  await N.evaluate(() => { window.detectBoxes = undefined; });
  await N.evaluate(() => saveUi({ vision: 'on' }));
  await pickPhoto(N, RED);
  t.ok(await until(N, 'new', 4000) || await until(N, 'pick', 100) || await until(N, 'done', 100),
    'detect.js가 없어도 한 장짜리 알아보기는 그대로 돈다');
  t.noErrors(N);

  // ── 검출기(detect.js): 좌표 환산 · 겹침 솎기 · 없을 때 ──
  const lb = await D.evaluate(() => letterbox(300, 900, 448));
  t.eq([Math.round(lb.dw * 1e4) / 1e4, lb.dh, Math.round(lb.scale * 1e6) / 1e6], [149.3333, 0, 0.497778], '긴 변을 맞추고 짧은 쪽에 여백');
  t.eq(await D.evaluate(() => {
    const b = unletterbox([{ x: 1 / 3, y: 0, w: 1 / 3, h: 1, score: 1 }], 300, 900, 448)[0];
    return [Math.round(b.x * 1e6) / 1e6, b.y, Math.round(b.w * 1e6) / 1e6, b.h, b.score];
  }), [0, 0, 1, 1, 1], '세로로 길쭉한 사진도 여백을 뺀 원본 좌표로 돌아온다');
  t.eq(await D.evaluate(() => nmsBoxes([{ x: 0, y: 0, w: .5, h: .5, score: .9 }, { x: .02, y: .02, w: .5, h: .5, score: .8 }], 0.4).length), 1, '겹친 상자는 하나만');
  t.eq(await D.evaluate(() => nmsBoxes([{ x: 0, y: 0, w: .3, h: .3, score: .9 }, { x: .5, y: .5, w: .3, h: .3, score: .8 }], 0.4).length), 2, '떨어진 상자는 둘 다');
  t.eq(await D.evaluate(() => {
    const [b] = nmsBoxes([{ x: 0, y: 0, w: .4, h: .4, score: 1 }, { x: .02, y: .02, w: .4, h: .4, score: 1 }], 0.4);
    return [Math.round(b.x * 1000) / 1000, Math.round(b.y * 1000) / 1000, b.w, b.h];
  }), [0.01, 0.01, 0.4, 0.4], '솎인 상자는 버리지 않고 평균을 낸다 (칸마다 상자를 조금씩 다르게 본다)');
  t.eq(await D.evaluate(() => decodeBoxes(new Float32Array(32 * 32 * 384), { W: new Float32Array(5 * 384), b: [-99, 0, 0, 0, 0], dim: 384, mean: new Float32Array(384) }, 32).length), 0, '음식이 없으면 상자도 없다');
  t.eq(await D.evaluate(() => {
    const W = new Float32Array(5 * 384), mean = new Float32Array(384);
    const feat = new Float32Array(32 * 32 * 384);
    feat[(17 * 32 + 9) * 384] = 1;                      // (9, 17) 칸만 음식
    W[0] = 20;                                          // foodness = 0번 줄
    for (let c = 1; c < 5; c++) W[c * 384] = 4;         // 네 변까지 4칸
    const out = decodeBoxes(feat, { W, b: [-10, 0, 0, 0, 0], dim: 384, mean }, 32);
    const b = out[0];
    return [out.length, b.x * 32, b.y * 32, b.w * 32, b.h * 32];
  }), [1, 5.5, 13.5, 8, 8], '음식인 칸은 칸 중심(9.5, 17.5)에서 네 변까지로 상자가 된다');

  // 두 층 머리(hidden)도 같은 길로 푼다 — 파이썬 학습이 2층을 고를 수 있다
  t.eq(await D.evaluate(() => {
    const dim = 4, hid = 3;
    const W1 = new Float32Array([1, 0, 0,  0, 1, 0,  0, 0, 1,  0, 0, 0]);   // dim × hidden
    const W = new Float32Array(5 * hid); W[0] = 20;                          // foodness = 첫 번째 은닉값
    for (let c = 1; c < 5; c++) W[c * hid] = 4;
    const feat = new Float32Array(4 * 4 * dim);
    feat[(2 * 4 + 1) * dim] = 1;                                             // (1, 2) 칸만
    const head = { dim, gdim: hid, hidden: hid, W1, b1: [0, 0, 0], W, b: [-10, 0, 0, 0, 0], mean: new Float32Array(dim) };
    const out = decodeBoxes(feat, head, 4);
    return [out.length, out[0] ? Math.round(out[0].w * 4) : 0];
  }), [1, 8], '두 층 머리도 상자를 낸다 (relu 뒤 같은 계산)');

  // 상자가 1개면 지금의 한 장짜리 흐름 그대로
  const E = await t.open({ init: { fn: fake, arg: { detect: [[0.1, 0.1, 0.5, 0.5]] } } });
  await tab(E, 'meals');
  await pickPhoto(E, RED);
  await E.click('[data-vision="on"]');
  t.ok(await until(E, 'new'), '상자가 하나면 지금의 한 장짜리 흐름 그대로');
  t.ok(await E.locator('#scanSheet').isHidden(), '상자가 하나면 검토 화면이 안 뜬다');

  // 상자가 둘 이상이면 검토 화면으로
  const F = await t.open({ init: { fn: fake, arg: { detect: [[0.05, 0.05, 0.4, 0.4], [0.5, 0.5, 0.4, 0.4]] } } });
  await tab(F, 'meals');
  await pickPhoto(F, RED);
  await F.click('[data-vision="on"]');
  await F.waitForFunction(() => !$('#scanSheet').hidden);
  t.eq(await F.locator('#scanSheet .scan-row').count(), 2, '상자가 둘이면 검토 화면이 열린다');
  t.eq(await F.evaluate(() => day().meals.length), 0, '검출만으로는 기록에 안 넣는다');
  t.eq(await F.evaluate(() => visionState), null, '폼의 결과 칸은 비운다 (검토 화면이 맡는다)');

  // 머리가 없거나 깨져 있으면 조용히 한 장짜리로
  const G = await t.open({ init: { fn: fake, arg: { detectHead: 'data:application/json,{"oops":1}' } } });
  t.eq(await G.evaluate(() => detectBoxes('nope')), [], '검출기가 깨졌으면 빈 목록');
  // ── 배운 보람: 다음 식판은 저절로 이름이 채워진다 ──
  // 급식 식판은 AI Hub 사진과 달라서 기본 분류기가 거의 못 맞힌다(진짜 식판에서 0/7). 그래서 이 기능의
  // 정확도는 **내가 고친 이름을 상자별로 배워 다음에 쓰는 고리**에 전부 달려 있다. 그 고리의 **보상**
  // 쪽(배운 뒤 저절로 채워지는가)을 여기서 본다 — 저장되는 것만 보면 고리가 끊겨도 통과한다.
  const Q = await t.open({ init: { fn: fake } });
  await tab(Q, 'meals');
  await Q.evaluate(() => saveUi({ vision: 'on' }));
  const LEFT = { x: 0.05, y: 0.2, w: 0.3, h: 0.5 };      // 왼쪽 반 = 초록
  const RIGHT = { x: 0.6, y: 0.2, w: 0.3, h: 0.5 };      // 오른쪽 반 = 노랑
  const scanAs = async (a, b) => {
    await Q.fill('#foodName', '자리맡기');                 // 고르는 순간 알아보기가 돌지 않게
    await pickPhoto(Q, a, b);
    await Q.waitForFunction(() => pendingPhoto);
    await Q.fill('#foodName', '');
    const id = await Q.evaluate(() => pendingPhoto);
    await Q.evaluate(([p, l, r]) => startScan(p, [l, r]), [id, LEFT, RIGHT]);
    await Q.waitForFunction(() => scan && scan.rows.every((r) => !r.busy), null, { timeout: 8000 });
    return id;
  };

  const first = await scanAs(GREEN, YELLOW);
  t.eq(await Q.evaluate(() => scan.rows.map((r) => r.name)), ['', ''], '처음 보는 음식은 이름이 비어 있다 (사람이 적는다)');
  await Q.evaluate(() => { scan.rows[0].name = '제육볶음'; scan.rows[1].name = '깍두기'; renderScan(); });
  await Q.click('#scanAdd');
  const ids1 = await Q.evaluate(() => day().meals.map((m) => m.id));
  t.ok(await untilVectors(Q, (k) => ids1.every((id) => k.includes(`${first}#${id}`))), '고친 이름을 상자별로 배운다');

  await scanAs(GREEN, YELLOW);                            // 다음 날 같은 반찬
  t.eq(await Q.evaluate(() => scan.rows.map((r) => r.name)), ['제육볶음', '깍두기'],
    '**다음 식판은 배운 이름으로 저절로 채워진다** (이 기능의 정확도가 여기에 달려 있다)');
  t.ok(await Q.evaluate(() => scan.rows.every((r) => r.kcal > 0)), '칼로리·양도 같이 채워진다');
  await Q.click('#scanAdd');
  t.eq(await Q.evaluate(() => day().meals.map((m) => m.name)), ['제육볶음', '깍두기', '제육볶음', '깍두기'],
    '한 번도 안 치고 넣을 수 있다');

  // 자리가 바뀌어도(왼쪽·오른쪽을 맞바꿔 담아도) 상자 속 음식으로 알아본다
  await scanAs(YELLOW, GREEN);
  t.eq(await Q.evaluate(() => scan.rows.map((r) => r.name)), ['깍두기', '제육볶음'],
    '자리가 바뀌면 이름도 따라 바뀐다 (자리가 아니라 상자 속 음식을 본다)');
  t.noErrors(Q, '배운 뒤 다음 식판');

  // ── 검토 화면을 쓴 뒤에도 식단 폼 자동완성이 살아 있어야 한다 ──
  // 자동완성 엔진을 둘이 나눠 쓰면서 "지금 어느 칸인지"를 전역에 두었다. 검토 화면이 'scan'으로
  // 바꿔 둔 채 끝나면, 그 뒤 식단 폼이 #scanSuggest(없는 것)를 그리려 해서 목록이 영영 안 떴다.
  const P = await t.open({ init: { fn: fake } });
  await tab(P, 'meals');
  await P.evaluate(() => startScan('p1', [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]));
  await P.click('[data-scan-name="0"]');
  await P.fill('[data-scan-type="0"]', '김치찌');
  await P.waitForFunction(() => !$('#scanSuggest').hidden, null, { timeout: 3000 });
  await P.click('#scanClose');
  t.eq(await P.evaluate(() => suggestKind), 'scan', '검토 화면을 닫아도 마지막으로 그린 칸은 scan으로 남는다');
  // focus 이벤트가 kind를 씻어 주는 것에 기대지 않는다 — 칸을 채우고 **직접** 그려 본다
  await P.evaluate(() => { $('#foodName').value = '김치찌'; $('#foodName').focus(); renderFoodSuggest('food'); });
  t.ok(!(await P.locator('#foodSuggest').isHidden()), '검토 화면을 쓴 뒤에도 식단 폼 자동완성이 뜬다');
  t.ok((await P.$$eval('#foodSuggest [data-food-pick] span', (x) => x.map((e) => e.textContent))).includes('김치찌개'),
    '후보도 제대로 나온다');
  await P.click('#foodSuggest [data-food-pick="0"]');
  t.ok((await P.inputValue('#foodName')).startsWith('김치'), '골라서 식단 폼 이름 칸에 들어간다 (검토 화면 쪽으로 새지 않는다)');
  t.noErrors(P, '검토 화면 뒤 식단 폼');

  // ── 이름 칸 자동완성 ──
  // 급식 식판은 자동 추측이 자주 틀려서(담긴 것이 후보 3개 안에 든 상자가 1/7) 이름을 사람이 고르는 게
  // 이 기능의 핵심인데, 검토 화면만 전체를 손으로 쳐야 했다.
  const H = await t.open({ init: { fn: fake } });
  await tab(H, 'meals');
  await H.evaluate(() => startScan('p1', [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]));
  await H.click('[data-scan-name="0"]');
  t.ok(await H.locator('[data-scan-type="0"]').isVisible(), '이름을 누르면 직접 적는 칸이 열린다');
  t.ok(await H.locator('#scanSuggest').isHidden(), '아직 안 쳤으면 후보 목록은 없다');

  await H.fill('[data-scan-type="0"]', '김치찌');
  await H.waitForFunction(() => !$('#scanSuggest').hidden, null, { timeout: 3000 });
  const cands = await H.$$eval('#scanSuggest [data-food-pick]', (x) => x.map((b) => b.querySelector('span').textContent));
  t.ok(cands.includes('김치찌개'), `몇 글자만 쳐도 아래에 후보 (${cands.slice(0, 3).join(', ')})`);
  t.ok(await H.evaluate(() => {
    const box = $('#scanSuggest').getBoundingClientRect(), inp = $('[data-scan-type="0"]').getBoundingClientRect();
    return box.top >= inp.bottom - 1 && Math.abs(box.left - inp.left) < 2;
  }), '목록은 이름 칸 바로 아래에 (식단 폼과 같은 자리)');

  await H.click(`#scanSuggest [data-food-pick="${cands.indexOf('김치찌개')}"]`);
  t.eq(await H.evaluate(() => scan.rows[0].name), '김치찌개', '후보를 누르면 그 줄 이름이 된다');
  t.eq(await H.evaluate(() => scan.rows[0].kcal), await H.evaluate(() => estimateKcal('김치찌개', scan.rows[0].amount).kcal),
    '양·칼로리도 같이 채운다 (scanSetName과 같은 길)');
  t.ok(await H.locator('#scanSuggest').count() === 0, '고르면 줄이 닫혀 목록도 사라진다');
  t.eq(await H.evaluate(() => day().meals.length), 0, '이름만 고른 것으로 기록에 넣지 않는다');

  // ESC는 목록만 닫는다 — 창까지 닫히면 고르던 것이 다 날아간다
  await H.click('[data-scan-name="1"]');
  await H.fill('[data-scan-type="1"]', '김치찌');
  await H.waitForFunction(() => !$('#scanSuggest').hidden, null, { timeout: 3000 });
  await H.keyboard.press('Escape');
  t.ok(await H.locator('#scanSuggest').isHidden(), 'ESC로 목록이 닫힌다');
  t.ok(await H.locator('#scanSheet').isVisible(), '그 ESC로 검토 화면까지 닫히지는 않는다');
  await H.keyboard.press('Escape');
  t.ok(await H.locator('#scanSheet').isHidden(), '한 번 더 누르면 검토 화면이 닫힌다');

  // ↑↓ Enter로도
  const I = await t.open({ init: { fn: fake } });
  await tab(I, 'meals');
  await I.evaluate(() => startScan('p1', [{ x: 0.05, y: 0.05, w: 0.3, h: 0.3 }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]));
  await I.click('[data-scan-name="0"]');
  await I.fill('[data-scan-type="0"]', '김치찌');
  await I.waitForFunction(() => !$('#scanSuggest').hidden, null, { timeout: 3000 });
  await I.keyboard.press('ArrowDown');
  await I.keyboard.press('Enter');
  t.ok(await I.evaluate(() => scan.rows[0].name.startsWith('김치')), '↑↓ Enter로도 고를 수 있다');
  await I.click('[data-scan-name="1"]');
  await I.fill('[data-scan-type="1"]', '표에없는내음식');
  await I.keyboard.press('Enter');
  t.eq(await I.evaluate(() => scan.rows[1].name), '표에없는내음식', '후보에 없으면 Enter가 적은 그대로 확인 (확인 버튼과 같게)');
  t.eq(await I.evaluate(() => day().meals.length), 0, '그 Enter로 식단이 추가되지는 않는다');

  // ── 보는 동안 이름을 쳐 넣었으면 검토 화면이 가로채지 않는다 ──
  // 검출에 2~4초가 걸린다. 다 친 이름을 창이 덮으면 친 것이 날아간다.
  const J = await t.open({ init: { fn: fake, arg: { detect: [[0.05, 0.05, 0.4, 0.4], [0.5, 0.5, 0.4, 0.4]] } } });
  await tab(J, 'meals');
  await pickPhoto(J, RED);
  await J.click('[data-vision="on"]');
  await J.waitForFunction(() => !$('#scanSheet').hidden, null, { timeout: 5000 });
  await J.evaluate(() => closeScan());
  const jTray = await J.evaluate(() => pendingPhoto);
  // 보는 데 2~4초가 걸리는 사이에 이름을 친 상황: 이름이 찬 채로 다시 보게 한다 (경주에 안 기대게 직접 부른다)
  await J.fill('#foodName', '내가직접적은음식');
  await J.evaluate(() => { scannedPhotos.clear(); return visionStart(pendingPhoto); });
  await J.waitForFunction(() => scannedPhotos.size > 0, null, { timeout: 5000 });
  t.ok(await J.locator('#scanSheet').isHidden(), '보는 동안 이름을 쳤으면 검토 화면이 안 뜬다');
  t.eq(await J.inputValue('#foodName'), '내가직접적은음식', '친 이름이 그대로 남는다');
  t.eq(await J.textContent('#photoName'), '✓ 첨부됨', '사진은 폼에 붙은 채 — 그대로 넣으면 된다');
  await J.click('#mealForm button[type="submit"]');
  t.eq(await J.evaluate(() => day().meals.map((m) => m.name)), ['내가직접적은음식'], '친 이름으로 들어간다');
  t.ok(!(await untilVectors(J, (k) => k.includes(jTray), 1200)),
    '음식이 여럿인 사진은 이름 하나로 넣어도 통째로 안 배운다 (검토 화면을 안 거쳤어도)');
  t.noErrors(J, '보는 중에 이름 치기');

  // ── 머리를 한 번 못 받아도 다음 사진에서 다시 받아 본다 ──
  // 예전엔 받기 전에 null을 박아 둬서 한 번 끊기면 그 세션 내내 검출기가 꺼졌다.
  const M = await t.open({ init: { fn: fake, arg: { detectHead: 'http://127.0.0.1:9/없는머리.json' } } });
  t.eq(await M.evaluate(() => detectBoxes('nope')), [], '못 받으면 빈 목록 (한 장짜리 흐름 그대로)');
  t.eq(await M.evaluate(() => detectHead), undefined, '못 받은 것은 기억하지 않는다 (다음에 다시 받아 본다)');
  t.eq(await M.evaluate(() => detectHeadP), null, '받는 중 표시는 끝나면 치운다');
  const G2 = await t.open({ init: { fn: fake, arg: { detectHead: 'data:application/json,{"oops":1}' } } });
  await G2.evaluate(() => detectBoxes('nope'));
  t.eq(await G2.evaluate(() => detectHead), null, '모양이 틀린 머리는 null로 굳힌다 (다시 받아도 그대로다)');
  t.eq(await G2.evaluate(async () => {        // 같이 불러도 한 번만 받는다
    let n = 0;
    const real = window.fetch;
    window.fetch = (...a) => { n += 1; return real(...a); };
    detectHead = undefined;
    await Promise.all([loadDetectHead(), loadDetectHead(), loadDetectHead()]);
    window.fetch = real;
    return n;
  }), 1, '세 번 같이 불러도 한 번만 받는다');
  t.noErrors(M, '머리 못 받음');

  t.noErrors(G, '검출기 없음');
  t.noErrors(F, '검출 → 검토 화면');
  t.noErrors(E, '상자 하나');
  t.noErrors(H, '검토 화면 자동완성');
  t.noErrors(I, '검토 화면 키보드');
}
