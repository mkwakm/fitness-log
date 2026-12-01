// 브라우저 없이 파일만 보고 확인하는 것들
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

export default async function (t) {
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const html = read('index.html'), app = read('app.js'), css = read('style.css'),
    sync = read('sync.js'), photos = read('photos.js'), sw = read('sw.js');

  // $('#id')로 찾는 요소가 index.html에 다 있어야 한다 (오타 하나면 그 기능이 통째로 죽는다).
  // JS가 그려 넣는 id도 센다 — 검토 화면의 #scanSuggest는 줄을 펼쳤을 때만 생긴다(열린 줄은 하나).
  // `id="${...}"`처럼 값이 끼워지는 것은 세지 않는다.
  const ids = new Set([...[html, app, sync, photos].flatMap((f) => [...f.matchAll(/id="([^"${]+)"/g)]).map((m) => m[1])]);
  const missing = [...new Set([app, sync, photos].flatMap((s) => [...s.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1])))]
    .filter((id) => !ids.has(id));
  t.eq(missing, [], "$('#id')로 찾는 요소가 다 있음 (index.html + JS가 그리는 것)");

  // 자동완성은 식단 폼과 식판 검토 화면이 나눠 쓴다. 어느 칸인지를 **늘 적어서** 불러야 한다 —
  // 빼면 전역(suggestKind)에 기대게 되고, 검토 화면이 'scan'으로 바꿔 둔 채 끝나면 식단 폼이 죽는다.
  const bare = [...app.matchAll(/(?:^|[^.\w])(renderFoodSuggest|hideFoodSuggest)\(\s*\)/gm)].map((m) => m[1]);
  t.eq(bare, [], '자동완성을 부를 때 어느 칸인지(food·scan)를 빼먹지 않음');

  // 검출기 머리의 모양 (깨진 채 올라가면 식판 스캔이 조용히 꺼진다 — detect.js가 빈 목록을 준다)
  const det = JSON.parse(read('food-detect.json'));
  const gdim = Number(det.hidden) || det.dim;
  t.eq(Buffer.from(det.W, 'base64').length, 5 * gdim * 4, 'food-detect.json: W 크기 = 5 × (hidden||dim) × 4 (foodness + ltrb 넷)');
  t.eq([det.b.length, det.mean.length], [5, det.dim], 'food-detect.json: b는 5개, mean은 dim개');
  t.ok(!det.hidden || (Buffer.from(det.W1, 'base64').length === det.dim * det.hidden * 4 && det.b1.length === det.hidden),
    'food-detect.json: 두 층이면 W1 = dim × hidden, b1 = hidden개');
  t.eq([det.input, det.patch, det.dim], [448, 14, 384], 'food-detect.json: 448 입력 · patch 14 · 384차원 (detect.js의 DETECT와 같아야 한다)');
  t.ok(det.foodness > 0 && det.foodness < 1 && det.iou > 0 && det.iou < 1,
    `food-detect.json: 기준값이 0~1 (foodness ${det.foodness} · iou ${det.iou})`);

  const files = [...sw.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  t.eq(files.filter((f) => f !== './' && !existsSync(join(ROOT, f))), [], 'sw.js가 캐시하는 파일이 다 있음');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  t.ok(scripts.every((f) => files.includes(f)), 'index.html이 읽는 스크립트가 전부 오프라인 캐시에 들어 있음');
  t.ok(scripts.indexOf('sync.js') < scripts.indexOf('app.js'), 'sync.js가 app.js보다 먼저 읽힘');

  const man = JSON.parse(read('manifest.json'));
  t.eq(man.icons.filter((i) => !existsSync(join(ROOT, i.src))).map((i) => i.src), [], 'manifest 아이콘 파일이 다 있음');

  for (const n of [1, 2, 3, 4, 5]) t.ok(css.includes(`--chart-${n}:`), `--chart-${n} 정의됨`);
  const varsOf = (block) => new Set([...block.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  const dark = varsOf(css.match(/:root \{([\s\S]*?)\}/)[1]);
  const light = varsOf(css.match(/:root\[data-theme="light"\] \{([\s\S]*?)\}/)[1]);
  t.eq([...dark].filter((v) => !light.has(v)), [], '밝은 테마에 어두운 테마 변수가 다 있음');

  // iOS 사파리는 16px 미만 입력칸을 누르면 화면을 확대한다
  const small = [...css.matchAll(/([^{}]*(?:input|select|textarea)[^{}]*)\{[^}]*font-size:\s*([^;]+);/g)]
    .map((m) => [m[1].trim().split('\n').pop(), m[2].trim()])
    .filter(([, size]) => !((/rem$/.test(size) ? parseFloat(size) * 16 : parseFloat(size)) >= 16));
  t.eq(small, [], '입력칸 글자를 16px 밑으로 내리는 CSS 없음');

  t.ok(/const SYNC_KEY = 'fitness-log-sync'/.test(sync), '토큰은 별도 키(fitness-log-sync)에 둠');
  t.ok(!/state\.\w*token/i.test(app + sync), 'state에 토큰을 넣는 코드 없음');
  t.eq([...(app + sync + photos).matchAll(/console\.(log|debug)\(|debugger\b/g)].map((m) => m[0]), [], '디버그 흔적 없음');
  t.ok(/const CACHE = 'fitness-log-v\d+'/.test(sw), 'sw.js 캐시 이름에 버전이 붙어 있음');
}
