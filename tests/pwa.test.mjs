// 서비스워커·오프라인·업데이트. file://에선 안 돌아서 작은 서버로 띄운다.
import { serve, wait, tab, ROOT } from './lib.mjs';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

export default async function (t) {
  const srv = await serve();
  try {
    const page = await t.open({ url: srv.url });
    await wait(page, 1500);
    const reg = await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return r?.active?.state ?? null; });
    t.eq(reg, 'activated', '서비스워커 활성');
    const version = readFileSync(join(ROOT, 'sw.js'), 'utf8').match(/const CACHE = '([^']+)'/)[1];
    const cached = await page.evaluate(async () => { const k = await caches.keys(); const c = await caches.open(k[0]); return { keys: k, n: (await c.keys()).length }; });
    t.eq(cached.keys, [version], `캐시 이름 = ${version}`);
    t.ok(cached.n >= 12, `앱 파일 ${cached.n}개 캐시`);

    // ── 오프라인 ──
    await page.evaluate(() => { state.days[todayStr()] = { meals: [{ id: 'x', type: '점심', name: '오프라인전', amount: '', kcal: 1 }], workouts: [], note: '' }; save(); });
    await page.context().setOffline(true);
    await page.reload();
    await page.waitForSelector('#mealList', { state: 'attached' });
    t.eq(await page.evaluate(() => day().meals[0]?.name), '오프라인전', '오프라인에서도 열리고 기록이 그대로');
    await page.click('[data-tab="workouts"]');
    await tab(page, 'now');
    await tab(page, 'now');
    await page.fill('#exName', '오프라인운동');
    await tab(page, 'now');
    await page.click('#workoutForm button[type=submit]');
    t.eq(await page.evaluate(() => day().workouts.length), 1, '오프라인에서도 기록됨');
    await page.context().setOffline(false);

    // ── 새 버전 배포 흉내: 파일을 바꾸고 캐시 버전을 올리면 ──
    srv.overrides.set('style.css', readFileSync(join(ROOT, 'style.css'), 'utf8') + '\n.__probe{}\n');
    srv.overrides.set('sw.js', readFileSync(join(ROOT, 'sw.js'), 'utf8').replace(version, 'fitness-log-test-next'));
    // 브라우저가 sw.js를 다시 받아 새 버전을 깔고 옛 캐시를 지울 때까지 기다린다 (고정 시간 대기는 들쭉날쭉하다)
    await page.reload();
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
      for (let k = 0; k < 50; k++) {
        const keys = await caches.keys();
        if (keys.length === 1 && keys[0] === 'fitness-log-test-next') break;
        await new Promise((r) => setTimeout(r, 100));
      }
    });
    await page.reload();
    await page.waitForSelector('#mealList', { state: 'attached' });
    const after = await page.evaluate(async () => ({ keys: await caches.keys(),
      probe: [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.selectorText === '.__probe'); } catch { return false; } }) }));
    t.ok(after.probe, '다시 열면 새 파일이 적용됨');
    t.eq(after.keys, ['fitness-log-test-next'], '옛 캐시는 지워짐');

    // ── 설치 정보 ──
    const man = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
    t.eq(man.display, 'standalone', '홈 화면에서 앱처럼 (standalone)');
    t.ok(['192x192', '512x512'].every((s) => man.icons.some((i) => i.sizes === s)), '192·512 아이콘');
    t.ok(man.icons.some((i) => (i.purpose || '').includes('maskable')), '안드로이드용 maskable 아이콘');
    const meta = await page.evaluate(() => ({ lang: document.documentElement.lang, vp: document.querySelector('meta[name=viewport]')?.content,
      noName: [...document.querySelectorAll('button')].filter((b) => b.offsetParent && !b.textContent.trim() && !b.getAttribute('aria-label')).length }));
    t.eq(meta.lang, 'ko', 'lang=ko');
    t.ok(/width=device-width/.test(meta.vp), 'viewport');
    t.eq(meta.noName, 0, '보이는 버튼은 모두 이름이 있음 (화면 읽기 프로그램)');

    // ── 바깥으로 나가는 요청은 서비스워커가 손대지 않는다 (2026-12-04에 찾은 결함) ──
    // 예전엔 모든 fetch를 가로채 앱 캐시에 넣어서 셋이 났다:
    //  ① Cache.put은 GET이 아니면 TypeError — 드라이브 저장·Gist 쓰기마다 처리 안 된 거부
    //  ② 캐시는 요청을 헤더째 저장한다 — Gist 토큰(Authorization)이 캐시 저장소에 남았다
    //  ③ 오프라인에서 낡은 API 응답을 성공처럼 돌려줬다
    await page.context().setOffline(false);
    const api = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, PATCH' });
      res.end('{"ok":1}');
    });
    await new Promise((r) => api.listen(0, '127.0.0.1', r));
    const apiUrl = `http://127.0.0.1:${api.address().port}/gists/abc`;
    const leaked = await page.evaluate(async (url) => {
      await fetch(url, { headers: { Authorization: 'token ghp_TESTONLY' } }).then((r) => r.text());
      await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' }).then((r) => r.text());
      await new Promise((r) => setTimeout(r, 400));
      const out = [];
      for (const n of await caches.keys()) {
        for (const k of await (await caches.open(n)).keys()) {
          if (k.url.includes('/gists/')) out.push({ cache: n, method: k.method, auth: k.headers.get('authorization') });
        }
      }
      return out;
    }, apiUrl);
    await new Promise((r) => api.close(r));
    t.eq(leaked, [], '외부 API 요청이 앱 캐시에 안 들어간다 (토큰은 fitness-log-sync에만 있어야 한다)');

    // 앱 파일(같은 출처 GET)은 그대로 캐시한다
    t.ok(await page.evaluate(async () => {
      await fetch('manifest.json').then((r) => r.text());
      const c = await caches.open((await caches.keys()).find((k) => k !== 'fitness-log-ai'));
      return (await c.keys()).some((k) => k.url.endsWith('manifest.json'));
    }), '앱 파일은 여전히 캐시된다');

    t.noErrors(page);
  } finally {
    await srv.close();
  }
}
