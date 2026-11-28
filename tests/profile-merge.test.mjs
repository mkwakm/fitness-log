// 설정(profile) 합치기: 새 기기에서 처음 설정·밝기만 만져도 쓰던 기기의 루틴·MET·부위·끼니 세트가
// 통째로 사라지면 안 된다(수정 시각만 보면 방금 만진 새 기기가 이긴다). 새 기기 설정은 "임시"로 본다.
import { tab, wait, ago } from './lib.mjs';

const established = (n = 10) => {
  const days = {};
  for (let i = 1; i <= n; i++) days[ago(i)] = { meals: [], note: '', updatedAt: 1000 + i, workouts: [{ id: 'e' + i, name: '벤치프레스', sets: [{ weight: 80, reps: 8, done: true }] }] };
  return {
    days,
    profile: { updatedAt: 5000, theme: 'dark', goalMode: 'cut', routines: { '가슴 날': [{ name: '벤치프레스', sets: 4, reps: 8 }] },
      mets: { 벤치프레스: 6.5 }, parts: { 풀오버: '등' }, mealSets: [{ id: 's1', name: '아침 루틴', items: [{ name: '바나나', kcal: 93 }] }] },
  };
};

export default async function (t) {
  // ── 새 기기: 처음 설정에서 목표를 누른 뒤 쓰던 기록을 가져옴 ──
  const fresh = await t.open();
  t.ok(await fresh.evaluate(() => state.profile.provisional === true), '빈 기기의 설정은 임시');
  await fresh.evaluate(() => { state.profile.goalMode = 'bulk'; state.profile.theme = 'light'; save(); });
  t.ok(await fresh.evaluate(() => state.profile.updatedAt > 5000), '새 기기 설정이 더 최근에 고쳐짐');
  const r1 = await fresh.evaluate((remote) => { mergeState(remote); return { ...state.profile, part: customPart('풀오버'), met: metOf('벤치프레스') }; }, established());
  t.eq([r1.routines?.['가슴 날']?.[0]?.name, r1.met, r1.part, r1.mealSets?.[0]?.name], ['벤치프레스', 6.5, '등', '아침 루틴'],
    '쓰던 기기의 루틴·MET·부위·끼니 세트가 살아남음');
  t.eq(r1.goalMode, 'cut', '설정은 쓰던 쪽으로');
  t.ok(!r1.provisional, '가져온 뒤엔 임시가 아님');
  t.eq(await fresh.evaluate(() => recordedDays()), 10, '기록은 그대로 합쳐짐');

  // ── 쓰던 기기가 새 기기 파일을 가져옴 (반대 방향) ──
  const old = await t.open();
  await old.evaluate((remote) => { state.days = remote.days; state.profile = { ...state.profile, ...remote.profile }; delete state.profile.provisional; save(); }, established());
  const newPhone = { days: { [ago(0)]: { meals: [{ id: 'n1', type: '점심', name: '김밥', kcal: 300 }], workouts: [], note: '', updatedAt: Date.now() } },
    profile: { provisional: true, updatedAt: Date.now(), goalMode: 'keep', routines: {}, theme: 'light' } };
  const r2 = await old.evaluate((remote) => { mergeState(remote); return { p: state.profile, days: Object.keys(state.days).length }; }, newPhone);
  t.eq([r2.p.routines?.['가슴 날']?.[0]?.name, r2.p.goalMode], ['벤치프레스', 'cut'], '새 기기 파일의 임시 설정이 쓰던 설정을 덮지 않음');
  t.eq(r2.days, 11, '새 기기에서 적은 기록은 들어옴');

  // ── 둘 다 쓰던 기기면 예전처럼 최근에 고친 쪽 ──
  const both = await old.evaluate((remote) => {
    mergeState({ days: {}, profile: { ...remote.profile, updatedAt: Date.now() + 10000, goalMode: 'bulk' } });
    const a = state.profile.goalMode;
    mergeState({ days: {}, profile: { ...remote.profile, updatedAt: 1, goalMode: 'keep' } });
    return [a, state.profile.goalMode];
  }, established());
  t.eq(both, ['bulk', 'bulk'], '둘 다 쓰던 기기: 최근 쪽이 이기고, 오래된 쪽은 무시');

  // ── 임시 기기도 일주일치 쌓이면 쓰던 기기 ──
  t.ok(await old.evaluate(() => profileSettled({ provisional: true }, Object.fromEntries(Array.from({ length: 7 }, (_, i) => [shiftDate(todayStr(), -i), { meals: [], workouts: [{ id: 'x' + i, name: '스쿼트', sets: [{ weight: 60, reps: 5 }] }], note: '' }])))), '임시라도 기록이 7일치면 쓰던 기기로 봄');
  t.ok(await old.evaluate(() => !profileSettled({ provisional: true }, {}) && profileSettled({}, {})), '플래그 없는 예전 설정은 쓰던 기기');

  // ── 실제 화면 흐름: 새 기기에서 백업 파일 가져오기 ──
  const flow = await t.open();
  await flow.evaluate(() => { state.profile.theme = 'light'; applyTheme(); save(); });
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'fl-')), 'backup.json');
  writeFileSync(file, JSON.stringify(established()));
  await flow.setInputFiles('#importFile', file);
  await wait(flow, 400);
  t.eq(await flow.evaluate(() => Object.keys(state.profile.routines || {})), ['가슴 날'], '백업 파일 가져오기로도 루틴이 살아남음');
  t.ok(await flow.evaluate(() => !JSON.parse(localStorage.getItem('fitness-log-v1')).profile.provisional), '저장된 설정도 임시가 아님');
  t.noErrors(fresh, '새 기기');
  t.noErrors(old, '쓰던 기기');
  t.noErrors(flow, '가져오기');
}
