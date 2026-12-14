// 데이터 구조 (localStorage "fitness-log-v1"):
// { profile: { weight, theme, mets, weightStep, restSec, foods, goal, updatedAt },
//   days: { "YYYY-MM-DD": { meals: [{id, type, name, amount, kcal}],
//                           workouts: [{id, name, minutes, ss?, sets: [{reps, weight, done, warmup?, drops?: [{weight, reps}]}]}],
//                           (ss: 슈퍼세트 묶음 표시 — 붙어 있는 운동끼리 같으면 한 묶음)
//                           split?: 그 날 한 분할 이름 ('하체·어깨') — 운동 전에 골라 둔다
//                           note, weight, deleted: [지운 id], updatedAt } } }
// updatedAt은 기기 간 병합 기준이라 save()가 자동으로 찍는다 (stampChanges).
// 음식 칼로리 표(FOOD_DB, DEFAULT_UNITS)는 food-db.js, 동기화·병합은 sync.js에 있습니다.
// ⚠️ 동기화 토큰은 이 저장값에 넣지 않는다 (별도 키 — sync.js 참고).
const STORAGE_KEY = 'fitness-log-v1';
const MEAL_ORDER = ['아침', '점심', '저녁', '간식'];
const DEFAULT_WEIGHT = 70;      // 체중을 아직 안 적었을 때 쓰는 기본값 (kg)
const MIN_PER_SET = 3;          // 운동 시간을 안 적었을 때 세트당 추정 시간 (분)
const DEFAULT_MET = 5.0;        // 일반 웨이트 트레이닝
const DEFAULT_PROFILE = {
  weight: DEFAULT_WEIGHT,
  theme: 'dark',
  mets: {},          // 운동 이름별로 직접 지정한 MET
  weightStep: 2.5,   // 중량 ± 버튼 단위 (kg)
  restSec: 90,       // 세트 완료 시 시작하는 휴식 시간 (초)
  foods: {},         // 직접 등록한 음식 { 이름: { kcal100, units } }
  goal: null,        // 하루 목표 칼로리 (안 정했으면 null)
  proteinGoal: null, // 하루 목표 단백질 g — '직접' 모드에서만 쓴다
  goalMode: null,    // 하루 목표 종류 'cut' | 'keep' | 'bulk' | 'custom' (안 정했으면 goal이 있으면 custom, 없으면 keep)
  body: null,        // 목표 계산용 { sex: 'm'|'f', age, height } — 없으면 체중으로 기초대사를 어림한다
  weeklyGoal: 3,     // 주 몇 번 운동할지
  waterGoal: 8,      // 하루 물 몇 잔
  routines: {},      // 저장해둔 루틴 { 이름: [{name, reps, sets, minutes}] }
  partGoals: {},     // 부위별 주간 목표 세트 수 { 가슴: 12, ... } — 안 정하면 비교 안 함
  volGoals: {},      // 부위별 주간 목표 볼륨(kg) { 가슴: 6000, ... } — 안 정하면 비교 안 함
  plates: null,      // 원판 계산기 { bar: 20, sizes: [20, 15, 10, 5, 2.5, 1.25] } — 안 정하면 DEFAULT_PLATES
  split: null,       // 분할 { days: ['가슴·삼두', '등·이두', '하체·어깨'], rest: [0, 3] (쉬는 요일, 0=일) } — 안 정하면 null
};

// 운동 이름으로 MET(운동 강도) 추정. 위에서부터 먼저 걸리는 것을 사용하므로 순서가 중요하다.
// (예: "레그레이즈"가 6.0 줄에 안 걸리도록 그 줄에는 "레그프레스"처럼 구체적인 이름만 둔다)
// 여기서 못 찾으면 DEFAULT_MET. 값이 안 맞으면 운동 카드에서 직접 고칠 수 있다(state.profile.mets).
const MET_TABLE = [
  [/줄넘기/, 11.0],
  [/버피|hiit|인터벌|크로스핏|타바타|케틀벨|마운틴클라이머|점핑잭/, 9.0],
  [/달리기|러닝|런닝|조깅|뛰기|트레드밀/, 8.0],
  [/수영/, 7.5],
  [/자전거|바이크|사이클|스피닝|로잉|일립티컬|스텝퍼|유산소|에어로빅|복싱|배드민턴|테니스|농구|축구|풋살/, 7.0],
  [/등산|하이킹|계단/, 6.5],
  [/스쿼트|데드리프트|런지|레그프레스|레그컬|레그익스텐션|힙쓰러스트|힙스러스트|하체/, 6.0],
  [/벤치|프레스|풀업|턱걸이|철봉|로우|랫|딥스|푸시업|팔굽혀펴기|컬|숄더|어깨|가슴|등운동|케이블|플라이|펙덱|레터럴|카프|trx/, 5.0],
  [/플랭크|복근|코어|크런치|윗몸|레그레이즈|브릿지|트위스트|앱롤러|롤아웃|데드버그|브이업|v업/, 3.8],
  [/걷기|산책|워킹/, 3.5],
  [/요가|필라테스|스트레칭|폼롤러/, 3.0],
];

// 운동 이름으로 부위 추정. MET_TABLE과 같은 규칙 — 위에서 먼저 걸리는 줄을 쓰므로 순서가 중요하다.
const PART_TABLE = [
  ['유산소', /줄넘기|버피|hiit|인터벌|크로스핏|타바타|달리기|러닝|런닝|조깅|뛰기|트레드밀|수영|자전거|바이크|사이클|스피닝|로잉|일립티컬|스텝퍼|유산소|에어로빅|등산|하이킹|계단|걷기|산책|워킹|복싱|배드민턴|테니스|농구|축구|풋살/],
  ['코어', /플랭크|복근|코어|크런치|윗몸|레그레이즈|브릿지|트위스트|앱롤러|할로우|사이드밴드/],
  ['하체', /스쿼트|데드리프트|런지|레그프레스|레그컬|레그익스텐션|힙쓰러스트|힙스러스트|카프|하체|둔근|스플릿|점프/],
  // 팔을 가슴·어깨보다 먼저 본다. "케이블푸시다운"이 케이블(가슴)로 먼저 걸리면 안 된다.
  // 삼두가 이두보다 먼저다 — 이두의 '컬'이 넓어서 "트라이셉컬"을 먼저 가져가면 안 된다.
  ['삼두', /삼두|트라이셉|킥백|푸시다운|프레스다운|딥스머신|클로즈그립/],
  ['이두', /이두|바이셉|암컬|프리처|해머컬|컬/],
  ['어깨', /숄더|어깨|레터럴|오버헤드|밀리터리|슈러그|아놀드|프론트레이즈|리어델트|후면삼각|측면삼각/],
  ['등', /풀업|턱걸이|철봉|로우|랫|등운동|시티드로|바벨로|백익스텐션|페이스풀|풀다운|친업|굿모닝/],
  ['가슴', /벤치|푸시업|팔굽혀펴기|가슴|체스트|플라이|펙덱|딥스|크로스오버|풀오버|덤벨프레스|머신프레스|인클라인|디클라인/],
  ['전신', /요가|필라테스|스트레칭|폼롤러|케틀벨|마운틴클라이머|점핑잭|trx|스내치|클린/],
];
const PART_ORDER = ['가슴', '등', '하체', '어깨', '이두', '삼두', '코어', '유산소', '전신', '기타'];
// 계획을 세울 때 "빠진 곳"을 보려면 안 한 부위도 보여야 한다
const MAIN_PARTS = ['가슴', '등', '하체', '어깨', '이두', '삼두', '코어'];
// 운동을 넣을 때 직접 고르는 버튼 (사용자: "풀오버가 가슴인지 등인지는 앱이 모른다")
const PICK_PARTS = ['가슴', '등', '하체', '어깨', '이두', '삼두', '코어', '유산소'];

// 이름으로 짐작한 부위. 직접 고른 적이 있으면 그 값이 이긴다.
function autoPart(name) {
  const n = metKey(name);
  const known = EX_INFO.get(n)?.part;          // 운동 목록에 있으면 그 부위 (이름 규칙보다 먼저)
  if (known) return known;
  for (const [part, re] of PART_TABLE) if (re.test(n)) return part;
  return '기타';
}
function customPart(name) {
  const p = state.profile.parts?.[metKey(name)];
  return PART_ORDER.includes(p) ? p : null;
}
// 부위는 MET과 같은 규칙이다: 한 번 고르면 같은 이름의 운동에 날짜 상관없이 모두 적용된다.
function setCustomPart(name, part) {
  if (!state.profile.parts) state.profile.parts = {};
  const key = metKey(name);
  if (part && PART_ORDER.includes(part)) state.profile.parts[key] = part;
  else delete state.profile.parts[key];   // 지우면 이름으로 짐작한 값으로 돌아간다
}
function partOf(name) {
  return customPart(name) ?? autoPart(name);
}

// 자동완성·"📋 운동 고르기"에 넣는 운동들은 exercise-db.js의 EXERCISES(부위별, 많이 하는 순).
// 직접 쓴 이름이 먼저 오고 이게 뒤에 붙는다.
const COMMON_EX = EXERCISES.map(([name]) => name);

const $ = (sel) => document.querySelector(sel);

// 저장값이 한 번 깨지면 앱이 안 열리고 브라우저 데이터를 지우는 것 말곤 방법이 없다.
// 읽을 때 모양을 한 번 고쳐서, 이상한 날짜는 버리고 나머지는 살린다. (safeDay는 sync.js)
function sanitizeDays(days) {
  const out = {};
  if (!days || typeof days !== 'object') return out;
  for (const [date, d] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !d || typeof d !== 'object') continue;
    out[date] = safeDay(d);
  }
  return out;
}
function load() {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    const raw = JSON.parse(text) || {};
    const profile = raw.profile && typeof raw.profile === 'object' ? raw.profile : {};
    migrateProfile(profile);
    // 아무것도 없던 기기의 설정은 "임시" — 다른 기기 기록을 가져오면 그쪽 설정(루틴·MET·부위…)이 이긴다 (sync.js의 profileSettled)
    return { days: sanitizeDays(raw.days), profile: { ...DEFAULT_PROFILE, ...profile, ...(text === null ? { provisional: true } : {}) } };
  } catch {
    return { days: {}, profile: { ...DEFAULT_PROFILE, provisional: true } };
  }
}
// 저장된 profile을 지금 모양으로 고친다. 읽을 때(load)와 다른 기기의 profile을 받을 때(sync.js) 부른다.
function migrateProfile(profile) {
  sanitizeProfile(profile);
  migrateArmParts(profile);
  migrateExKeys(profile);
  return profile;
}
// 망가진(또는 일부러 만든) 동기화·백업 파일의 설정이 앱을 멈추거나 화면에 코드를 넣지 않게 모양을 고친다.
// 등록 음식 하나가 null이면 운동·식단·기록 탭이 다 멈췄고, 부위 목표·나이·키·루틴 세트 수의 '"><img …>'는 칸의 value="…"로 들어가 돌았다.
function sanitizeProfile(p) {
  const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) && typeof v !== 'object' ? Number(v) : null);
  const str = (v) => (typeof v === 'string' ? v : '');
  for (const k of ['weight', 'weightStep', 'restSec', 'weeklyGoal', 'waterGoal']) {
    if (k in p && !(num(p[k]) > 0)) p[k] = DEFAULT_PROFILE[k];
    else if (k in p) p[k] = num(p[k]);
  }
  for (const k of ['goal', 'proteinGoal']) if (k in p) p[k] = num(p[k]);
  if ('theme' in p && p.theme !== 'light' && p.theme !== 'dark') p.theme = DEFAULT_PROFILE.theme;
  if ('goalMode' in p && typeof p.goalMode !== 'string') p.goalMode = null;   // 이름이 맞는지는 goalMode()가 본다
  for (const k of ['mets', 'parts', 'partGoals', 'volGoals', 'foods', 'routines']) if (k in p && !obj(p[k])) p[k] = {};
  // 숫자만 담는 표: 숫자가 아니면 뺀다
  for (const k of ['mets', 'partGoals', 'volGoals']) {
    if (obj(p[k])) for (const [key, v] of Object.entries(p[k])) { if (num(v) === null) delete p[k][key]; else p[k][key] = num(v); }
  }
  if (obj(p.parts)) for (const [key, v] of Object.entries(p.parts)) if (!PART_ORDER.includes(v)) delete p.parts[key];
  if (obj(p.foods)) {
    for (const [k, f] of Object.entries(p.foods)) {
      if (!obj(f) || !(num(f.kcal100) >= 0)) { delete p.foods[k]; continue; }
      f.kcal100 = num(f.kcal100);
      if ('protein100' in f) f.protein100 = num(f.protein100);
      if ('units' in f) {
        if (!obj(f.units)) delete f.units;
        else for (const [u, g] of Object.entries(f.units)) { if (!(num(g) > 0)) delete f.units[u]; else f.units[u] = num(g); }
      }
    }
  }
  if (obj(p.routines)) {
    for (const [k, items] of Object.entries(p.routines)) {
      if (!Array.isArray(items)) { delete p.routines[k]; continue; }
      p.routines[k] = items.filter((it) => obj(it) && typeof it.name === 'string' && it.name).map((it) => ({
        ...it,
        ...('sets' in it ? { sets: num(it.sets) } : {}),
        ...('reps' in it ? { reps: Array.isArray(it.reps) ? it.reps.map((r) => num(r) ?? 0) : num(it.reps) } : {}),
        ...('minutes' in it ? { minutes: num(it.minutes) } : {}),
        ...('rest' in it ? { rest: num(it.rest) } : {}),
      }));
    }
  }
  if ('mealSets' in p) {
    p.mealSets = Array.isArray(p.mealSets) ? p.mealSets.filter((m) => obj(m) && m.id && Array.isArray(m.items)).map((m) => ({
      ...m, id: String(m.id).replace(/[^\w-]/g, '_'), name: str(m.name),
      items: m.items.filter(obj).map((it) => ({ ...it, name: str(it.name), amount: str(it.amount), kcal: num(it.kcal), protein: num(it.protein) })),
    })) : [];
  }
  if ('split' in p && p.split !== null && !(obj(p.split) && Array.isArray(p.split.days))) p.split = null;
  if (obj(p.split)) {
    p.split.days = p.split.days.filter((x) => typeof x === 'string');
    p.split.rest = Array.isArray(p.split.rest) ? p.split.rest.filter((x) => Number.isInteger(x) && x >= 0 && x <= 6) : [];
  }
  for (const k of ['plates', 'body']) if (k in p && p[k] !== null && !obj(p[k])) delete p[k];
  if (obj(p.plates)) {
    if (num(p.plates.bar) === null) delete p.plates.bar;   // null이면 plateCfg가 0kg 바로 읽는다 — 지워서 기본 20kg으로
    else p.plates.bar = num(p.plates.bar);
    if ('sizes' in p.plates) p.plates.sizes = Array.isArray(p.plates.sizes) ? p.plates.sizes.map(num).filter((x) => x > 0) : [];
  }
  if (obj(p.body)) {
    if ('sex' in p.body && p.body.sex !== 'm' && p.body.sex !== 'f') delete p.body.sex;
    for (const k of ['age', 'height']) if (k in p.body) p.body[k] = num(p.body[k]);
  }
  return p;
}
// 운동 이름 키가 바뀌었다(2026-10-15: 띄어쓰기 무시, 다른 이름 → 정식 이름). 예전 키로 저장된
// 직접 정한 MET·부위를 새 키로 옮긴다. 같은 키로 모이는 값이 여럿이면 이미 새 키에 있던 값을 남긴다.
function migrateExKeys(profile) {
  for (const field of ['mets', 'parts']) {
    const old = profile[field];
    if (!old || typeof old !== 'object') continue;
    const out = {};
    for (const [k, v] of Object.entries(old)) if (metKey(k) === k) out[k] = v;
    for (const [k, v] of Object.entries(old)) if (!Object.hasOwn(out, metKey(k))) out[metKey(k)] = v;
    profile[field] = out;
  }
}
// '팔'을 이두·삼두로 나눴다(2026-10-15). 예전에 정해 둔 주간 목표 세트와 직접 고른 부위를
// 그대로 두면 어디에도 안 보이는 값이 되므로 둘로 옮긴다. 목표 세트는 반씩 나눈다.
function migrateArmParts(profile) {
  const goals = profile.partGoals;
  if (goals && Object.hasOwn(goals, '팔')) {
    const half = Math.round(Number(goals['팔']) / 2) || 0;
    for (const p of ['이두', '삼두']) if (!goals[p] && half) goals[p] = half;
    delete goals['팔'];
  }
  const parts = profile.parts;
  if (parts) for (const [k, v] of Object.entries(parts)) if (v === '팔') parts[k] = autoPart(k);
}

// 기기 간 병합에 쓸 수정 시각. 바뀐 날짜에만 찍으려고 직전 내용과 비교한다.
// (모든 수정 지점에 일일이 touch()를 넣는 것보다 빠뜨릴 일이 없다)
let lastSeen = {};
function coreOf(obj) {
  return JSON.stringify({ ...obj, updatedAt: undefined });
}
function seedStamps() {
  lastSeen = { profile: coreOf(state.profile) };
  Object.entries(state.days).forEach(([date, d]) => { lastSeen[date] = coreOf(d); });
}
function stampChanges() {
  const now = Date.now();
  Object.entries(state.days).forEach(([date, d]) => {
    const json = coreOf(d);
    if (lastSeen[date] === json) return;
    if (lastSeen[date] !== undefined || !d.updatedAt) d.updatedAt = now;
    lastSeen[date] = json;
  });
  const pj = coreOf(state.profile);
  if (lastSeen.profile !== pj) {
    if (lastSeen.profile !== undefined || !state.profile.updatedAt) state.profile.updatedAt = now;
    lastSeen.profile = pj;
  }
}

// 입력 중에는 저장이 잦아져 기록이 많을수록 느려진다. 화면은 바로 갱신하고 저장만 미룬다.
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; save(); }, 400);
}
function flushSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  save();
}

let storageFull = false;
function save() {
  stampChanges();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    storageFull = false;
  } catch (err) {
    // 공간이 꽉 차면 예외가 그대로 튀어나와 화면이 반응 없이 멈춘다. 잡아서 알려준다.
    if (!storageFull) {
      storageFull = true;
      alert('저장 공간이 꽉 찼어요.\n三 메뉴 → 동기화·백업에서 내보내기로 백업한 뒤, 오래된 기록을 정리해 주세요.\n(지금 적은 내용은 아직 저장되지 않았습니다)');
    }
  }
  scheduleAutoSave();        // 파일 자동 저장 (sync.js)
  syncAfterEdit();           // 잠잠해지면 Gist에도 올린다 (sync.js)
  driveAfterEdit();          // 잠잠해지면 구글 드라이브(Claude가 읽는 문서)에도 (sync.js)
}

let state = load();
let currentDate = todayStr();
let kcalTouched = false;  // 칼로리를 직접 고쳤으면 자동 계산으로 덮어쓰지 않는다
let pendingPhoto = null;  // 식단 폼에서 고른 사진 id (아직 기록에 안 붙은 상태)
let range = 7;            // 통계 기간 (일)
let liftPick = '';        // 중량 추이로 보고 있는 운동
let volPart = '';         // 볼륨 추이로 보고 있는 부위
let exSheetName = null;
// 펼쳐 둔 운동 카드. 카드는 접힌 게 기본이고, 방금 추가한 운동만 펼쳐 둔다.
// 이 기기 화면 상태라 기록에는 안 들어가고, 다시 그려도 유지돼야 해서 따로 기억한다.
const exOpen = new Set();
const exMetaOpen = new Set();   // 시간·MET를 펼쳐 둔 운동 (다시 그려도 그대로 — 안 그러면 고치는 도중에 접힌다)   // 상세를 열어 둔 운동 이름 (안 열었으면 null)
let partPick = null;      // 운동 폼에서 직접 고른 부위 (null이면 이름으로 짐작한 것을 쓴다)

function todayStr(d = new Date()) {
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d - off).toISOString().slice(0, 10);
}
function shiftDate(str, delta) {
  const d = new Date(str + 'T00:00:00');
  d.setDate(d.getDate() + delta);
  return todayStr(d);
}
function day(date = currentDate) {
  if (!state.days[date]) state.days[date] = { meals: [], workouts: [], note: '' };
  return state.days[date];
}
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// 앱을 연 시각에 맞는 끼니를 골라둔다. (새벽/밤은 간식)
function defaultMealType(d = new Date()) {
  const h = d.getHours();
  if (h < 5) return '간식';
  if (h < 11) return '아침';
  if (h < 15) return '점심';
  if (h < 21) return '저녁';
  return '간식';
}
// 지운 항목의 id를 남겨둔다. 안 그러면 다른 기기와 합칠 때 지운 게 되살아난다.
function markDeleted(id, date = currentDate) {
  const d = day(date);
  (d.deleted ??= []).push(id);
}
function isEmptyDay(d) {
  return !d || (d.meals.length === 0 && d.workouts.length === 0 && !d.note && !d.weight && !d.water && !d.sessionMin
    && !d.fat && !d.muscle && !d.waist && !d.bodyPhotos?.length);
}
function fmtDate(str) {
  return str.slice(5).replace('-', '/');   // 2026-09-21 → 09/21
}

// ---------- 아이콘 ----------
// index.html의 SVG 스프라이트(#i-이름). 색깔 이모지를 다 걷어 내고 같은 굵기의 단색 선 아이콘으로 바꿨다(사용자 요구).
// 쓰는 곳은 탭·메뉴·자주 누르는 버튼뿐 — 카드 제목·문장엔 아이콘을 붙이지 않는다.
function ic(name) {
  return `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

// ---------- 테마 ----------
function applyTheme() {
  const dark = state.profile.theme !== 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // 메뉴 글자는 늘 "Theme"(사용자가 고른 한 단어). 지금 어느 쪽인지는 아이콘으로 — 누르면 반대로 바뀐다
  $('#themeIc').innerHTML = ic(dark ? 'moon' : 'sun');
  $('#themeBtn').setAttribute('aria-label', dark ? 'Theme — 지금 어두운 화면, 누르면 밝게' : 'Theme — 지금 밝은 화면, 누르면 어둡게');
  $('#themeColor').content = dark ? '#15191b' : '#f4f6f5';
}

// ---------- 식단 칼로리 계산 ----------
// 입력한 이름에서 음식 표의 항목을 찾는다.
// 한국어는 "현미밥 / 볶음밥 / 바나나우유"처럼 뒤쪽이 핵심 단어라, 이름이 표의 키로 "끝날" 때만 잡는다.
// (그냥 포함으로 찾으면 "김치전"이 "김치"로 잡혀 칼로리가 엉뚱해진다.)
// 여러 개 걸리면 가장 긴(구체적인) 키를 쓴다. 예: "제로콜라"는 "콜라"가 아니라 "제로콜라".
function foodName(name) {
  return String(name ?? '').trim().toLowerCase().replace(/\s+/g, '');
}
// 직접 등록한 음식(profile.foods)이 기본 표(FOOD_DB)보다 우선한다.
function allFoods() {
  return { ...FOOD_DB, ...(state.profile.foods || {}) };
}
function findFoodIn(n) {
  const table = allFoods();
  if (Object.hasOwn(table, n)) return { key: n, food: table[n] };
  let best = null;
  for (const key of Object.keys(table)) {
    if (n.endsWith(key) && (!best || key.length > best.key.length)) best = { key, food: table[key] };
  }
  return best;
}
// 표기만 다른 이름 (식약처 표는 오른쪽 표기를 쓴다)
const SPELLING = [['계란', '달걀'], ['쭈꾸미', '주꾸미'], ['까스', '가스'], ['후라이', '프라이'], ['쏘세지', '소시지'], ['소세지', '소시지'],
  ['만두국', '만둣국'], ['뼈해장국', '뼈다귀해장국'], ['자장', '짜장'], ['쨈', '잼'],
  // 급식에 흔한데 사람들이 '드'를 빼고 쓴다 (표에는 '스크램블드에그'로 있다)
  ['스크램블에그', '스크램블드에그'], ['스크렘블', '스크램블']];
function findFood(name) {
  const n = foodName(name);
  if (!n) return null;
  const hit = findFoodIn(n);
  if (hit && !hit.food.generic) return hit;
  // 못 찾았거나 "○○찌개 평균"으로만 잡혔으면 표기를 바꿔 한 번 더 (계란말이 → 달걀말이, 돈까스 → 돈가스)
  for (const alt of spellingAlts(n)) {
    const again = findFoodIn(alt);
    if (again && !again.food.generic) return again;
  }
  return hit;
}

// 표기만 다른 이름들. 표의 이름이 어느 쪽인지 음식마다 달라서(돈가스 ↔ 생선까스) 양쪽으로 다 바꿔 본다.
function spellingAlts(n) {
  const all = SPELLING.reduce((s, [a, b]) => s.replaceAll(a, b), n);
  const out = all === n ? [] : [all];
  for (const [a, b] of SPELLING) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const alt = n.replaceAll(x, y);
      if (alt !== n && !out.includes(alt)) out.push(alt);
    }
  }
  return out;
}

// 표에 없는 음식을 지금 적은 양·칼로리 기준으로 등록한다.
function rememberFood(name, amount, kcal, protein) {
  const key = foodName(name);
  if (!key || !(kcal > 0) || BAD_KEYS.has(key)) return;   // "__proto__"로 저장하면 키가 아니라 프로토타입이 바뀐다
  // 표에 있던 음식을 고쳐 기억하는 거면 그 음식의 단위(1그릇=500g 등)를 그대로 써야 다음에도 같은 양이 된다
  const base = findFood(name)?.food;
  const grams = amountToGrams(amount, base) ?? base?.units?.['인분'] ?? DEFAULT_UNITS['인분'];
  if (!state.profile.foods) state.profile.foods = {};
  state.profile.foods[key] = {
    kcal100: Math.round(kcal / grams * 1000) / 10,
    protein: protein > 0 ? Math.round(protein / grams * 1000) / 10 : 0,
    units: { ...(base?.units || {}) },
    ...(base?.kind ? { kind: base.kind } : {}),
  };
  save();
}

// "200g", "1공기", "1.5개", "300ml" → 그램 수. 모르는 단위면 null.
// "1.5인분", "1/2그릇", "한 공기", "반공기", "두개", "한그릇반" → { n, unit }
const KO_NUM = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 석: 3, 넷: 4, 네: 4, 다섯: 5, 여섯: 6, 반: 0.5 };
function parseAmount(amount) {
  const s = String(amount ?? '').trim().replace(/\s+/g, '');
  let m, n, unit, spoken = false;
  if ((m = s.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)(.*)$/))) { n = Number(m[1]) / Number(m[2]); unit = m[3]; spoken = true; }
  else if ((m = s.match(/^(\d*\.?\d+)(.*)$/))) { n = Number(m[1]); unit = m[2]; }
  else if ((m = s.match(/^(하나|다섯|여섯|한|둘|두|셋|세|석|넷|네|반)(.*)$/))) { n = KO_NUM[m[1]]; unit = m[2]; spoken = true; }
  else return null;
  if (unit.length > 1 && unit.endsWith('반')) { n += 0.5; unit = unit.slice(0, -1); }   // 한그릇반 → 1.5그릇
  // 단위 없이 숫자만이면 g, "반"·"1/2"처럼 말로 한 양이면 1인분 기준
  if (!unit) unit = spoken ? '인분' : 'g';
  return n > 0 ? { n, unit } : null;
}
function amountToGrams(amount, food) {
  const parsed = parseAmount(amount);
  if (!parsed) return null;
  const { n, unit } = parsed;
  if (unit === 'g' || unit === 'ml' || unit === 'cc') return n;
  if (unit === 'kg' || unit === 'l') return n * 1000;
  // Object.hasOwn 없이 찾으면 "1toString" 같은 입력이 프로토타입 함수를 집어 NaN이 된다
  const table = { ...DEFAULT_UNITS, ...(food?.units || {}) };
  const grams = Object.hasOwn(table, unit) ? Number(table[unit]) : 0;
  return grams > 0 ? n * grams : null;
}

// 음식 이름 + 양 → { kcal, grams, key, assumed }. 모르는 음식이면 null.
function estimateKcal(name, amount) {
  const hit = findFood(name);
  if (!hit) return null;
  const per = (g) => ({
    kcal: Math.round(hit.food.kcal100 * g / 100),
    protein: Math.round((hit.food.protein || 0) * g / 100 * 10) / 10,
    grams: g,
    key: hit.key,
    generic: !!hit.food.generic,
    kind: hit.food.kind,
  });
  const grams = amountToGrams(amount, hit.food);
  if (grams != null) return { ...per(grams), assumed: false };
  // 양을 안 적었거나 모르는 단위면 1인분 기준으로 추정
  const base = hit.food.units?.['인분'] ?? hit.food.units?.['개'] ?? hit.food.units?.['그릇'] ?? 100;
  return { ...per(base), assumed: true };
}

function updateMealHint() {
  const name = $('#foodName').value;
  const est = estimateKcal(name, $('#foodAmount').value);
  const hint = $('#mealHint');
  if (!est) {
    if (!kcalTouched) { $('#foodKcal').value = ''; $('#foodProtein').value = ''; }
    const kcal = Number($('#foodKcal').value);     // 비운 뒤에 읽어야 직전 음식 값이 섞이지 않는다
    hint.innerHTML = !name.trim() ? ''
      : kcal > 0
        ? `표에 없는 음식이에요. <button type="button" class="link-btn" id="rememberFood">＋ 이 음식 기억하기</button>`
        : '표에 없는 음식이에요. 칼로리를 직접 적어 주세요.';
    return;
  }
  const custom = Object.hasOwn(state.profile.foods || {}, est.key) ? ' (내가 등록한 음식)' : '';
  // 표에 딱 맞는 이름이 없어 "○○찌개 평균"으로 잡았으면 그렇다고 말한다 (틀릴 수 있다는 걸 알아야 고친다)
  const what = est.generic ? `'${esc(est.key)}' 종류 평균으로 추정` : esc(est.key);
  const typed = Number($('#foodKcal').value);
  const fixed = kcalTouched && typed > 0 && typed !== est.kcal;
  hint.innerHTML = `${what} ${est.grams}g 기준 약 ${est.kcal} kcal · 단백질 ${est.protein}g${custom}` +
    (est.assumed ? ' · 양을 안 적어 1인분으로 추정' : '') +
    (est.kind === 's' ? ' · 밥은 따로 적어 주세요' : '') +
    (fixed ? ` <button type="button" class="link-btn" id="rememberFood">＋ 고친 칼로리로 기억하기</button>` : '');
  if (!kcalTouched) { $('#foodKcal').value = est.kcal; $('#foodProtein').value = est.protein || ''; }
}
function resetMealForm() {
  $('#foodName').value = $('#foodAmount').value = $('#foodKcal').value = $('#foodProtein').value = '';
  $('#mealHint').textContent = '';
  $('#photoName').textContent = '';
  $('#mealPhoto').value = '';
  pendingPhoto = null;
  kcalTouched = false;
  hideFoodSuggest('food');
}

// ---------- 소모 칼로리 ----------
// 그 날 적은 체중 → 없으면 그 전에 마지막으로 적은 체중 → 그것도 없으면 기본값.
// 과거 기록의 소모 칼로리가 "그때 체중"으로 계산되도록 날짜별로 본다.
function bodyWeight(date = currentDate) {
  const own = Number(state.days[date]?.weight);
  if (own > 0) return own;
  // 맨몸 운동 볼륨(volumeOf)이 운동마다 이걸 부른다. 2년치에서 날짜를 정렬하면 그만큼 느려져서
  // 배열을 만들지 않고 한 번만 훑어 "보고 있는 날 이전의 마지막 체중"을 찾는다.
  let last = '', kg = 0;
  for (const d in state.days) {
    if (d <= date && d > last && Number(state.days[d].weight) > 0) { last = d; kg = Number(state.days[d].weight); }
  }
  if (kg > 0) return kg;
  const fallback = Number(state.profile?.weight);
  return fallback > 0 ? fallback : DEFAULT_WEIGHT;
}
// 체중을 적은 날만 (추이 그래프용)
// 몸 변화: 체중(day.weight)과 함께 체지방률·골격근량·허리 둘레를 날짜별로 (인바디 결과를 옮겨 적는다)
const BODY_METRICS = [
  { key: 'weight', label: '체중', unit: 'kg', step: 0.1 },
  { key: 'fat', label: '체지방', unit: '%', step: 0.1 },
  { key: 'muscle', label: '골격근', unit: 'kg', step: 0.1 },
  { key: 'waist', label: '허리', unit: 'cm', step: 0.5 },
];
function bodyEntries(key) {
  return Object.keys(state.days)
    .filter((d) => Number(state.days[d][key]) > 0)
    .sort()
    .map((date) => ({ date, value: Number(state.days[date][key]) }));
}
// "체중 79kg · 체지방 18%" (달력 그 날 보기·정리 글)
function bodyText(d) {
  return BODY_METRICS.filter((m) => Number(d?.[m.key]) > 0).map((m) => `${m.label} ${Number(d[m.key])}${m.unit}`).join(' · ');
}
function weightEntries() {
  return Object.keys(state.days)
    .filter((d) => Number(state.days[d].weight) > 0)
    .sort()
    .map((date) => ({ date, weight: Number(state.days[date].weight) }));
}
// 운동 이름별로 직접 지정한 MET. 이름이 같으면 모든 날짜에 함께 적용된다.
// 같은 운동인지 보는 키. 대소문자·띄어쓰기를 무시하고("벤치 프레스" = "벤치프레스"),
// 운동 목록의 다른 이름은 정식 이름으로 바꾼다("사레레" = "사이드레터럴레이즈").
// 그래서 어느 이름으로 적어도 지난 기록·최고 기록·추이·직접 정한 MET·부위가 하나로 이어진다.
// 적은 이름은 그대로 둔다(보이는 이름을 바꾸지 않는다). 키가 바뀌면 profile의 저장 키도 옮길 것(migrateExKeys).
function metKey(name) {
  const k = exKey(name);
  return EX_ALIAS.get(k) ?? k;
}
// 운동 목록에서 부르는 정식 이름 (목록에 없으면 null)
function exCanon(name) {
  return EX_INFO.get(metKey(name))?.name ?? null;
}
function customMet(name) {
  const v = Number(state.profile.mets?.[metKey(name)]);
  return v > 0 ? v : null;
}
function setCustomMet(name, value) {
  if (!state.profile.mets) state.profile.mets = {};
  const key = metKey(name);
  if (value > 0) state.profile.mets[key] = value;
  else delete state.profile.mets[key];   // 지우면 자동 추정으로 돌아간다
}
function metOf(name) {
  return customMet(name) ?? autoMet(name);
}
// 운동 목록에 있는데 이름 규칙이 못 잡는 운동은 부위로 (데드버그·팔로프프레스가 5.0이면 크런치 3.8보다 세게 잡힌다)
const PART_MET = { 코어: 3.8, 유산소: 7.0 };
function autoMet(name) {
  const n = metKey(name);
  const info = EX_INFO.get(n);
  if (info?.met) return info.met;              // 이름 규칙이 못 잡는 것(유산소·올림픽 리프트)만 목록에 적혀 있다
  for (const [re, met] of MET_TABLE) if (re.test(n)) return met;
  return PART_MET[info?.part] ?? DEFAULT_MET;
}
// 시간을 직접 적었으면 그 값이 사실이므로 그대로 쓰고, 안 적었으면 완료한 세트 수로 추정한다.
function minutesOf(w) {
  const m = Number(w.minutes);
  if (m > 0) return m;
  // 유산소는 적은 시간이 곧 운동 시간 (워밍업 걷기도 넣는다)
  if (cardioMode(w)) {
    const t = [...countedSets(w), ...warmupsCounted(w)].reduce((n, s) => n + nonNeg(s.min), 0);
    if (t > 0) return Math.round(t);
  }
  // 워밍업도 시간은 든다 — 볼륨·기록에선 빼도 시간(→ 소모 칼로리) 추정엔 넣는다
  return (countedSets(w).length + warmupsCounted(w).length) * MIN_PER_SET;
}
function isEstimated(w) {
  return !(Number(w.minutes) > 0) && !(cardioMode(w) && w.sets.some((s) => nonNeg(s.min) > 0));
}
// 소모 칼로리 = MET × 체중(kg) × 시간(h)
function burnOf(w, weight = bodyWeight()) {
  return Math.round(metOf(w.name) * weight * (minutesOf(w) / 60));
}
// 완료 체크한 세트만 집계한다. 하나도 체크 안 했으면 (체크를 안 쓰는 경우) 전체를 집계.
// 덕분에 "계획만 넣어둔 세트"가 볼륨·칼로리에 먼저 잡히지 않는다.
// 워밍업 세트(set.warmup)는 몸을 데우는 가벼운 세트라 볼륨·세트 수·최고 기록·과부하 제안에서 뺀다.
// 안 빼면 워밍업을 많이 한 날이 더 많이 한 날처럼 보이고, 첫 세트(워밍업) 기준으로 "다 채웠다"를 잘못 판단한다.
function workSets(w) {
  return w.sets.filter((s) => !s.warmup);
}
function countedSets(w) {
  const work = workSets(w);
  const done = work.filter((s) => s.done);
  return done.length ? done : work;
}
function warmupsCounted(w) {
  const ws = w.sets.filter((s) => s.warmup);
  const done = ws.filter((s) => s.done);
  return w.sets.some((s) => s.done) ? done : ws;
}
function doneCount(w) {
  return workSets(w).filter((s) => s.done).length;
}
// 워밍업 다음 무게: 첫 본 세트의 절반(무게 단위로), 이미 워밍업이 있으면 그것과 본 세트의 가운데
function nextWarmup(w) {
  const step = Number(state.profile.weightStep) || 2.5;
  const snap = (x) => Math.round(Math.round(x / step) * step * 100) / 100;
  const work = Number(workSets(w)[0]?.weight) || 0;
  const prev = Number(w.sets.filter((s) => s.warmup).at(-1)?.weight) || 0;
  // 보조 기구는 핀을 더 꽂는 쪽이 가볍다. 핀 0(맨몸)에서도 워밍업을 짤 수 있다.
  if (isAssistLoad(w.name)) {
    return { weight: prev ? snap((prev + work) / 2) : scaleLoad(w.name, work, 0.5), reps: 10, done: false, warmup: true };
  }
  const raw = prev ? (prev + work) / 2 : work * 0.5;
  return { weight: work > 0 ? Math.max(step, snap(raw)) : null, reps: 10, done: false, warmup: true };
}
// 세트를 완료한 시각(set.doneAt)으로 세트 사이 쉰 시간을 되짚는다.
// 20분이 넘으면 쉰 게 아니라 자리를 비운 것으로 보고 뺀다.
const MAX_REST_SEC = 20 * 60;
function restGaps(w) {
  const stamps = w.sets.map((s) => Number(s.doneAt) || 0).filter(Boolean).sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < stamps.length; i++) {
    const sec = Math.round((stamps[i] - stamps[i - 1]) / 1000);
    if (sec > 0 && sec <= MAX_REST_SEC) gaps.push(sec);
  }
  return gaps;
}
function avgRest(w) {
  const gaps = restGaps(w);
  return gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0;
}
function mmss(sec) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

// ---------- 맨몸 운동이 드는 체중 ----------
// 풀업 10회의 볼륨이 0kg이면 맨몸 운동은 기록에 안 남는다. 그래서 볼륨에 "체중 × 비율"을 더한다.
// 비율표(BW_LOAD)와 근거는 exercise-db.js, 설계는 docs/superpowers/specs/2026-12-03-bodyweight-volume-design.md.
// **최고 기록·1RM·정체 감지는 이걸 안 쓴다**(맨몸은 횟수로 따진다 — 체중이 변하면 과거 PR이 흔들린다).
function bwRatio(name) {
  return BW_LOAD.get(metKey(name)) ?? 0;
}
// 보조(어시스트) 기구: 적은 무게는 "핀 무게"라 체중에서 뺀다. 핀을 내리면(실력이 늘면) 볼륨이 오른다.
function isAssist(name) {
  return isAssistName(metKey(name));
}
// 적은 무게가 "든 무게"인가. 어시스트 기구에 적는 숫자는 **덜어 준 무게**라 부하가 아니다.
// 이걸 무게로 읽으면 PR·1RM·그래프·정체가 전부 거꾸로 돈다 — 보조를 40→10kg로 줄이면(= 세졌으면)
// 1RM 그래프가 51→13으로 내려가고 "정체 (1RM 3번 연속 제자리)"라고 말했다.
// 사용자 결정은 "PR은 횟수로"다(설계 문서: PR 경로는 안 건드린다 — 적은 무게가 부하일 때만 성립하는 말이었다).
// 그래서 어시스트는 맨몸과 같이 **횟수**로 따진다: 무게를 0으로 읽으면 기존의 맨몸 갈래
// (rm === 0 → 횟수 비교)가 그대로 적용되고 새 갈래를 만들 필요가 없다.
// 적은 무게가 "보조(덜어 준) 무게"인가. **방향이 걸린 모든 곳이 이 하나를 쓴다.**
// `isAssist`만 보면 안 된다: 이름에 '어시스'가 있어도 비율표(BW_LOAD)에 없으면 체중을 모르니
// 뺄 수가 없다. 그런 이름('풀업어시스트' 등)을 반쪽만 뒤집으면 볼륨·워밍업·드롭은 일반 운동처럼
// 세면서 과부하 제안만 "보조를 줄여 봐요"라고 말해 한 화면에서 방향이 엇갈렸다(2026-12-04).
function isAssistLoad(name) {
  return isAssist(name) && !!bwRatio(name);
}
function isOwnLoad(name) {
  return !isAssistLoad(name);
}
// PR·1RM 계산에 쓸 무게. 집계(volumeOf)는 이걸 쓰지 않는다 — 볼륨은 체중 − 핀으로 센다.
function prWeight(name, s) {
  return isOwnLoad(name) ? nonNeg(s?.weight) : 0;
}
// 세트를 여러 개 훑을 때 쓰는 모양. prWeight는 세트마다 metKey를 두 번 거쳐서,
// 2년치에서 세트 루프 안에 두면 render가 눈에 보이게 밀린다 — 운동마다 한 번만 판별한다.
function prWeigher(name) {
  const own = isOwnLoad(name);
  return (s) => (own ? nonNeg(s?.weight) : 0);
}
// 그 운동이 드는 체중 몫. 과거 기록은 그때 체중으로 계산된다(소모 칼로리와 같은 규칙).
// 비율이 없는 운동은 0을 돌려주고 bodyWeight()를 아예 부르지 않는다(볼륨 집계가 느려지지 않게).
function bwBase(name, date = currentDate) {
  const r = bwRatio(name);
  return r ? Math.round(bodyWeight(date) * r * 100) / 100 : 0;
}
// 세트 하나가 실제로 들어 올린 무게
function loadOf(name, weight, date = currentDate) {
  const base = bwBase(name, date);
  if (!base) return nonNeg(weight);
  return isAssistLoad(name) ? Math.max(0, base - nonNeg(weight)) : base + nonNeg(weight);
}
// 음수는 0으로 본다. 화면에서는 못 넣게 막지만, 다른 기기에서 망가진 값이 넘어오면
// 볼륨이 음수가 되어 합계·그래프가 통째로 어긋난다.
// date는 그 기록의 날짜다 — 안 넘기면 보고 있는 날 체중으로 과거 볼륨을 계산한다(과거는 그때 체중으로).
function volumeOf(w, date = currentDate) {
  const base = bwBase(w.name, date);                       // 운동마다 한 번만 (세트마다 부르면 느리다)
  const assist = isAssistLoad(w.name);
  const load = base
    ? (x) => (assist ? Math.max(0, base - nonNeg(x.weight)) : base + nonNeg(x.weight))
    : (x) => nonNeg(x.weight);
  // kg 단위로 반올림한다 — 체중 × 비율은 51.2kg 같은 값이라 그대로 두면 요약에 "5,145.6 kg"이 뜬다.
  // 운동마다 반올림해 두면 하루 요약(합)과 카드에 적힌 숫자가 어긋나지도 않는다.
  return Math.round(countedSets(w).reduce((v, s) => v + segsOf(s).reduce((t, x) => t + nonNeg(x.reps) * load(x), 0), 0));
}
// 세트에 **적힌** 무게만으로 센 볼륨이 있나 — 운동 상세의 모드(lift/body)를 가르는 데 쓴다.
// volumeOf로 가르면 맨몸 운동이 lift가 되어 "최고 1RM 0kg"이 뜬다(PR은 횟수로 두기로 했다).
function hasOwnLoad(w) {
  if (!isOwnLoad(w.name)) return false;      // 어시스트는 적은 무게가 부하가 아니다 (횟수로 따진다)
  return countedSets(w).some((s) => segsOf(s).some((x) => nonNeg(x.reps) * nonNeg(x.weight) > 0));
}
// 운동 폼 한 줄: 체중을 볼륨에 쓰는 운동이면 그 근거. 설명이 아니라 그때그때 달라지는 값이라
// 화면에 둔다(칼로리 추정 근거와 같은 자리). 안내는 도움말(HELP)에 있다.
function bwHintText(name) {
  const r = bwRatio(name);
  if (!r) return '';
  const kg = Math.round(bwBase(name));
  return isAssistLoad(name)
    ? `<span class="muted">보조 무게를 기구에 보이는 그대로 적으세요 — 체중 ${kg}kg에서 빼서 볼륨을 세요.</span><br>`
    : `<span class="muted">체중의 ${Math.round(r * 100)}%(${kg}kg)를 볼륨에 넣어 세요.</span><br>`;
}
// 어시스트는 "부하"와 "적는 무게"가 반대 방향이다. 부하를 f배로 만들려면 적는 무게를 이렇게 바꾼다:
//   핀 = base − f × (base − 핀). 선형 사상이라 두 핀 무게의 중간값은 핀 공간에서도 그대로 중간값이다.
// 워밍업 자동·다음 워밍업·드롭이 모두 이 하나를 쓴다.
function scaleLoad(name, weight, f, date = currentDate) {
  const step = Number(state.profile.weightStep) || 2.5;
  const snap = (x) => Math.round(Math.round(x / step) * step * 100) / 100;
  const w = nonNeg(weight);
  if (!isAssistLoad(name)) return snap(w * f);
  const base = bwBase(name, date);    // isAssistLoad면 비율·체중이 둘 다 0보다 커서 base > 0
  return Math.min(base, Math.max(0, snap(base - (base - w) * f)));
}
// 드롭세트: 한 세트 안에서 무게를 내려 바로 이어 한 것. set.drops = [{ weight, reps }, …] (없으면 보통 세트)
// 세트 수는 1세트로 세고, 볼륨·횟수에는 드롭까지 더한다. 최고 기록·1RM·과부하 제안은 본 세트(첫 무게)로 본다.
// 다른 기기에서 망가진 값이 넘어와도 화면이 안 깨지게 배열·객체만 받는다.
function dropsOf(s) {
  return Array.isArray(s?.drops) ? s.drops.filter((d) => d && typeof d === 'object') : [];
}
function segsOf(s) {
  return [s, ...dropsOf(s)];
}
// ---------- 유산소 ----------
// 러닝·사이클·로잉 같은 유산소는 무게×횟수가 아니라 시간(분)·거리(km)로 적는다: set = { min, km, warmup?, done }.
// 부위가 유산소인 운동이 그렇다. 예전에 무게×횟수로 적어 둔 기록은 그 모양 그대로 보여 준다(기록을 바꾸지 않는다).
function isCardioName(name) {
  return !!name && partOf(name) === '유산소';
}
function isCardioSet(s) {
  return !!s && typeof s === 'object' && ('min' in s || 'km' in s);
}
function cardioMode(w) {
  if (!w || !isCardioName(w.name)) return false;
  const sets = Array.isArray(w.sets) ? w.sets : [];
  return sets.some(isCardioSet) || !sets.some((s) => Number(s.weight) > 0 || Number(s.reps) > 0);
}
function cardioRow(s = {}) {
  return { min: s?.min ?? null, km: s?.km ?? null, ...(s?.warmup ? { warmup: true } : {}) };
}
function cardioText(s) {
  const m = nonNeg(s?.min);
  const k = nonNeg(s?.km);
  return [m ? `${m}분` : '', k ? `${k}km` : ''].filter(Boolean).join(' ') || '-';
}
function cardioSum(w) {
  const sets = countedSets(w);
  return {
    min: Math.round(sets.reduce((n, s) => n + nonNeg(s.min), 0) * 10) / 10,
    km: Math.round(sets.reduce((n, s) => n + nonNeg(s.km), 0) * 100) / 100,
  };
}
// 페이스: 1km에 몇 분 (러닝에서 흔히 보는 값). 시간·거리가 둘 다 있을 때만
function paceText(min, km) {
  if (!(min > 0) || !(km > 0)) return '';
  const sec = Math.round((min * 60) / km);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}/km`;
}
function cardioSummary(w, { pace = true } = {}) {
  const { min, km } = cardioSum(w);
  return [min ? `${min}분` : '', km ? `${km}km` : '', pace ? paceText(min, km) : ''].filter(Boolean).join(' · ');
}
// ± 버튼 한 번에 바뀌는 양, 비웠을 때 값
function fieldStep(field) {
  return field === 'weight' ? (Number(state.profile.weightStep) || 2.5) : field === 'km' ? 0.5 : 1;
}

// 세트를 새로 만들 때(세트 추가·불러오기·지난번대로) 드롭 모양도 같이 옮긴다
function copySet(s) {
  if (isCardioSet(s)) return { ...cardioRow(s), done: false };
  const drops = dropsOf(s).map((d) => ({ weight: d.weight ?? null, reps: d.reps ?? 0 }));
  return { weight: s.weight ?? null, reps: s.reps ?? 0, ...(s.warmup ? { warmup: true } : {}), ...(drops.length ? { drops } : {}), done: false };
}
// 다음 드롭: 직전 무게의 80%를 무게 단위로 맞춰서, 횟수는 그대로 (보통 20~30% 내린다)
// 보조 기구는 핀을 **더 꽂아야** 가벼워진다 — 부하의 80%가 되는 핀 무게로(scaleLoad).
function nextDrop(prev, name = '') {
  const step = Number(state.profile.weightStep) || 2.5;
  const w = Number(prev.weight) || 0;
  if (isAssistLoad(name)) return { weight: scaleLoad(name, w, 0.8), reps: Number(prev.reps) || 10 };
  const weight = w > 0 ? Math.max(step, Math.round(Math.round(w * 0.8 / step) * step * 100) / 100) : null;
  return { weight, reps: Number(prev.reps) || 10 };
}
// ---------- 슈퍼세트 ----------
// 두 운동 이상을 번갈아 하는 것(A1 → B1 → 휴식 → A2 → B2). 운동마다 묶음 표시(w.ss)를 달고,
// **붙어 있는 운동끼리 같은 표시**면 한 묶음이다. 순서를 바꾸거나 지워서 떨어지면 저절로 풀린다(ssNormalize).
// 볼륨·최고 기록·과부하는 지금처럼 운동별로 따로. 바뀌는 건 휴식뿐이다(묶음을 한 바퀴 돌아야 쉰다).
function ssRuns(workouts) {
  const runs = [];
  workouts.forEach((w) => {
    const last = runs.at(-1);
    if (last && w.ss && last[0].ss === w.ss) last.push(w);
    else runs.push([w]);
  });
  return runs;
}
function ssRunOf(w, workouts = day().workouts) {
  return ssRuns(workouts).find((r) => r.includes(w)) ?? [w];
}
// 혼자 남은 표시는 지우고, 떨어진 두 묶음이 같은 표시를 쓰면 뒤 묶음에 새 표시를 준다
function ssNormalize(workouts = day().workouts) {
  const seen = new Set();
  ssRuns(workouts).forEach((run) => {
    if (run.length < 2) { run.forEach((w) => { delete w.ss; }); return; }
    if (seen.has(run[0].ss)) { const id = uid(); run.forEach((w) => { w.ss = id; }); }
    seen.add(run[0].ss);
  });
}
// 위아래 두 운동을 묶거나(아래 운동이 이미 다른 묶음이면 그 묶음째로) 푼다
function ssToggle(aId, bId, workouts = day().workouts) {
  const i = workouts.findIndex((w) => w.id === aId);
  const a = workouts[i], b = workouts[i + 1];
  if (!a || !b || b.id !== bId) return;
  if (a.ss && a.ss === b.ss) {
    // 풀기: 아래쪽 운동들에 새 표시를 줘서 둘로 나눈다 (한 개만 남는 쪽은 ssNormalize가 지운다)
    const id = uid();
    const run = ssRunOf(a, workouts);
    run.slice(run.indexOf(b)).forEach((w) => { w.ss = id; });
  } else {
    const id = a.ss || uid();
    ssRunOf(b, workouts).forEach((w) => { w.ss = id; });
    a.ss = id;
  }
  ssNormalize(workouts);
}
// 이 세트를 끝냈을 때 같은 바퀴에 남은 운동이 있나 (있으면 쉬지 않고 바로 넘어간다)
function ssMoreInRound(w, i, workouts = day().workouts) {
  const run = ssRunOf(w, workouts);
  return run.length > 1 && run.slice(run.indexOf(w) + 1).some((x) => x.sets[i] && !x.sets[i].done);
}
// 날짜를 옮기거나 루틴으로 불러올 때: 묶음은 그대로, 표시만 새로 (같은 날 두 번 불러와도 안 섞이게)
function ssRemap() {
  const map = new Map();
  return (ss) => (ss ? (map.has(ss) ? map.get(ss) : (map.set(ss, uid()), map.get(ss))) : undefined);
}

// 오늘 가장 최근에 완료한 세트 ("방금 세트에 드롭"이 붙을 자리)
function lastDoneSet(d = day()) {
  let best = null;
  d.workouts.forEach((w) => w.sets.forEach((s, i) => {
    if (s.done && (!best || (Number(s.doneAt) || 0) >= (Number(best.s.doneAt) || 0))) best = { w, i, s };
  }));
  return best;
}
// "↘ 드롭"을 누르면 붙일 세트: 가장 최근에 완료한 세트, 없으면 마지막 세트
function dropTarget(w) {
  let at = w.sets.length - 1, t = -1;
  w.sets.forEach((s, i) => { if (s.done && (Number(s.doneAt) || 0) >= t) { t = Number(s.doneAt) || 0; at = i; } });
  return at;
}
function nonNeg(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
// 1회 최대 중량 추정 (Epley). 100kg×1(=100)보다 90kg×8(=114)이 더 센 기록인데,
// 최고 중량만 보면 그걸 구분하지 못해서 세트끼리 비교할 땐 이 값을 쓴다.
function oneRM(weight, reps) {
  if (!(weight > 0) || !(reps > 0)) return 0;
  if (reps === 1) return Math.round(weight);      // 1회를 실제로 들었으면 그게 곧 1RM (공식대로면 3% 부풀려진다)
  if (reps > 12) reps = 12;                       // 고반복은 공식이 과하게 잡혀 12회로 제한
  return Math.round(weight * (1 + reps / 30));
}
// 모든 날짜를 통틀어 이 운동의 최고 기록. 중량이 없는 맨몸 운동은 횟수로 따진다.
// 동점이면 먼저 세운 날이 남아서, 예전 기록을 다시 찍은 날은 신기록으로 치지 않는다.
// a가 b보다 센 기록인가: 1RM → 같으면 더 무겁게 든 쪽 → 무게가 없으면(맨몸·어시스트) 횟수.
// 화면과 정리 글이 **같은 함수**를 써야 "카드엔 신기록인데 정리 글엔 없다"가 안 생긴다
// (report.js의 rpBetter가 이걸 부른다).
function betterRec(a, b) {
  if (!a) return false;
  if (!b) return true;
  return a.rm > b.rm || (a.rm === b.rm && a.weight > b.weight) || (!a.rm && !b.rm && a.reps > b.reps);
}
// 운동 하나(카드)의 가장 센 세트
function workoutTop(w) {
  let top = null;
  const weigh = prWeigher(w.name);          // 어시스트는 0 → "무게가 없으면 횟수로" 갈래를 탄다
  for (const s of countedSets(w)) {
    const weight = weigh(s);
    const reps = Number(s.reps) || 0;
    if (!weight && !reps) continue;
    const rec = { weight, reps, rm: oneRM(weight, reps) };
    if (betterRec(rec, top)) top = rec;
  }
  return top;
}
// 그 운동의 최고 기록과, 그 날 신기록을 세운 **카드 하나**의 id를 한 번 훑어서 같이 낸다.
// 신기록 규칙 (정리 글과 같다):
//  · **그 전 날짜**까지의 최고를 넘겼을 때만 — 처음 해 본 날은 비교할 게 없다.
//  · 같은 날 여러 줄로 적었으면 실제로 넘긴 한 줄에만. 예전엔 9/28 바벨로우를 세 줄로 적으면
//    카드·달력·오운완에서 **셋 다** 신기록이 됐다(정리 글만 맞았다, 2026-12-04).
// 두 번 훑지 않으려고 하나로 묶었다 — 카드는 최고 기록 글과 신기록 배지를 같이 쓴다.
function exBest(name, date) {
  const key = metKey(name);
  let best = null, bestDate = null, before = null, dayTop = null, dayId = null;
  // 날짜 오름차순으로 봐야 동점일 때 "먼저 세운 날"이 남는다.
  // (Object.entries는 키를 만든 순서라 날짜순이 아니다)
  for (const d of Object.keys(state.days).sort()) {
    if (d === date) before = best;              // 그 전 날짜까지의 최고 (그 날 기록을 보기 전에 찍어 둔다)
    for (const w of state.days[d].workouts) {
      if (metKey(w.name) !== key) continue;
      const top = workoutTop(w);
      if (betterRec(top, best)) { best = top; bestDate = d; }
      if (d === date && betterRec(top, dayTop)) { dayTop = top; dayId = w.id; }
    }
  }
  return {
    best: best ? { ...best, date: bestDate } : null,
    prId: before && betterRec(dayTop, before) ? dayId : null,
  };
}
// 모든 날짜를 통틀어 이 운동의 최고 기록 (신기록 배지는 exBest의 prId로 본다)
function personalBest(name) {
  return exBest(name, null).best;
}

// ---------- 점진적 과부하 제안 ----------
// 지난번에 목표 횟수를 다 채웠으면 다음엔 조금 올리라고 알려준다.
// "다 채웠다"는 완료 체크한 세트가 2개 이상이고, 그 세트들의 횟수가 모두 첫 세트 이상인 경우.
// ---------- 세트 강도: 몇 개 더 할 수 있었나 (RIR) ----------
// set.rir = 0·1·2·3(3은 "3개 이상"). 고르는 건 선택이다(방금 완료한 세트 아래에만 뜬다).
// 과부하 제안이 이걸 본다: 한계(0)였던 세트가 있으면 무게를 그대로, 모든 세트에 셋 이상 남았으면 두 단위 올린다.
const RIR_CHOICES = [0, 1, 2, 3];
function rirOf(s) {
  if (s?.rir === null || s?.rir === undefined || s?.rir === '') return null;
  const v = Number(s.rir);
  return Number.isInteger(v) && v >= 0 && v <= 3 ? v : null;
}
function rirLabel(v) {
  return v >= 3 ? '3+' : String(v);
}
function rirPickHtml(w, i, s) {
  const cur = rirOf(s);
  return `<div class="rir-pick" role="group" aria-label="이 세트 뒤에 몇 개 더 할 수 있었나요">
    <span>몇 개 더?</span>${RIR_CHOICES.map((v) => `<button type="button" class="${cur === v ? 'on' : ''}" data-rir="${w.id}:${i}:${v}" aria-pressed="${cur === v}">${rirLabel(v)}</button>`).join('')}
  </div>`;
}

function overloadTip(name, before = currentDate) {
  if (isCardioName(name)) return null;      // 유산소는 무게·횟수를 올리는 운동이 아니다
  const last = lastRecord(name, before);
  if (!last) return null;
  const sets = countedSets(last.workout);
  if (sets.length < 2) return null;
  const target = Number(sets[0].reps) || 0;
  if (!target) return null;
  const allDone = sets.every((s) => (Number(s.reps) || 0) >= target);
  if (!allDone) return null;

  const weight = Number(sets[0].weight) || 0;
  // 세트 강도를 적었으면: 한계까지 간 세트가 있으면 그대로, 모든 세트에 셋 이상 남았으면 크게
  const rirs = sets.map(rirOf);
  if (rirs.includes(0)) return { kind: 'hold', from: weight, reps: target, date: last.date };
  const easy = rirs.every((v) => v !== null && v >= 3);
  if (weight > 0) {
    const unit = Number(state.profile.weightStep) || 2.5;
    const step = easy ? unit * 2 : unit;
    // 세트마다 무게가 달랐으면(피라미드 등) 첫 세트 무게만 말하면 틀린 말이 된다
    const varied = new Set(sets.map((x) => Number(x.weight) || 0)).size > 1;
    // 보조 기구는 핀을 **내리는** 것이 무게를 올리는 것이다 (0 아래로는 갈 곳이 없다 = 맨몸)
    const assist = isAssistLoad(name);
    const to = assist ? Math.max(0, Math.round((weight - step) * 100) / 100) : Math.round((weight + step) * 100) / 100;
    return { kind: 'weight', from: weight, to, step, varied, ...(assist ? { assist } : {}), ...(easy ? { easy } : {}), reps: target, date: last.date };
  }
  // 맨몸 운동은 무게 대신 횟수를 올린다
  return { kind: 'reps', from: target, to: target + (easy ? 3 : 2), ...(easy ? { easy } : {}), date: last.date };
}
// 지난번 세트 모양 그대로 새 세트를 만든다. 세트마다 무게·횟수가 달랐으면 그대로 따라간다
// (피라미드로 하는 사람에게 "모든 세트 같은 무게"를 채워 주면 매번 다 고쳐야 한다).
// progress면 지난번을 다 채웠을 때 세트마다 한 단위씩 올려 둔다(폼·계획에서 추가할 때).
// 루틴 불러오기는 "최근 기록 그대로"라고 말하므로 올리지 않는다. reps를 주면(루틴) 횟수는 그걸 쓴다.
function setsLikeLast(name, count = 0, reps = null, { progress = false } = {}) {
  const last = lastRecord(name, shiftDate(currentDate, 1));   // 오늘 것까지 포함해서 가장 최근
  if (isCardioName(name)) {
    // 유산소: 지난번 시간·거리 그대로 (무게×횟수로 적던 예전 기록이면 빈 칸 하나)
    const prev = last && cardioMode(last.workout) ? last.workout.sets : [];
    const n = Math.max(1, Number(count) || prev.length || 1);
    return Array.from({ length: n }, (_, i) => ({ ...cardioRow(prev[Math.min(i, prev.length - 1)]), done: false }));
  }
  const src = last ? last.workout.sets : [];
  const tip = progress ? overloadTip(name) : null;
  const bump = tip?.kind === 'weight' ? (tip.assist ? -tip.step : tip.step) : 0;   // 보조는 핀을 줄이는 쪽
  const n = Math.max(1, Number(count) || src.length || 1);
  return Array.from({ length: n }, (_, i) => {
    const s = src[Math.min(i, src.length - 1)] || {};
    const w = Number(s.weight) > 0 ? Math.max(0, Math.round((Number(s.weight) + (s.warmup ? 0 : bump)) * 100) / 100) : null;   // 워밍업은 안 올린다
    const pick = Array.isArray(reps) ? reps[Math.min(i, reps.length - 1)] : reps;
    const r = tip?.kind === 'reps' ? tip.to : (Number(pick) || Number(s.reps) || 10);
    const drops = dropsOf(s).map((d) => ({ weight: d.weight ?? null, reps: d.reps ?? 0 }));
    return { weight: w, reps: s.warmup ? (Number(s.reps) || 10) : r, ...(s.warmup ? { warmup: true } : {}), ...(drops.length ? { drops } : {}), done: false };
  });
}
function setsVary(sets) {
  return new Set(sets.map((x) => `${Number(x.weight) || 0}×${Number(x.reps) || 0}`)).size > 1;
}
function overloadText(tip) {
  // 보조 기구는 "핀을 줄이는" 말로 해야 방향이 맞는다 (올리라고 하면 더 쉽게 하라는 말이 된다)
  if (tip.assist) {
    const easy = tip.easy ? ' 여유가 많았어요(3개 이상 남음).' : '';
    if (tip.varied) return `지난번 세트를 다 채웠어요.${easy} 오늘은 보조를 세트마다 ${tip.step}kg 줄여 봐요.`;
    return tip.to > 0
      ? `지난번 보조 ${tip.from}kg × ${tip.reps}회를 다 채웠어요.${easy} 오늘은 보조를 ${tip.to}kg로 줄여 봐요.`
      : `지난번 보조 ${tip.from}kg × ${tip.reps}회를 다 채웠어요.${easy} 오늘은 보조 없이 해 봐요.`;
  }
  if (tip.kind === 'hold') return `지난번 ${tip.from ? `${tip.from}kg × ` : ''}${tip.reps}회, 한계까지 간 세트가 있었어요. 오늘은 같은 무게로 여유를 만들어 봐요.`;
  const easy = tip.easy ? ' 여유가 많았어요(3개 이상 남음).' : '';
  if (tip.kind === 'weight' && tip.varied) return `지난번 세트를 다 채웠어요.${easy} 오늘은 세트마다 +${tip.step}kg 어때요?`;
  if (easy) {
    return tip.kind === 'weight'
      ? `지난번 ${tip.from}kg × ${tip.reps}회를 다 채웠어요.${easy} 오늘은 ${tip.to}kg 어때요?`
      : `지난번 ${tip.from}회를 다 채웠어요.${easy} 오늘은 ${tip.to}회 어때요?`;
  }
  return tip.kind === 'weight'
    ? `지난번 ${tip.from}kg × ${tip.reps}회를 다 채웠어요. 오늘은 ${tip.to}kg 어때요?`
    : `지난번 ${tip.from}회를 다 채웠어요. 오늘은 ${tip.to}회 어때요?`;
}

// 보고 있는 날보다 이전에 같은 운동을 한 가장 최근 기록
function lastRecord(name, before = currentDate) {
  const key = metKey(name);
  if (!key) return null;
  for (const date of Object.keys(state.days).filter((d) => d < before).sort().reverse()) {
    const w = state.days[date].workouts.find((x) => metKey(x.name) === key);
    if (w) return { date, workout: w };
  }
  return null;
}
// 세트를 "60kg×10, 60×10" 처럼 짧게
function setsText(w) {
  if (cardioMode(w)) return w.sets.map((s) => (s.warmup ? 'W ' : '') + cardioText(s)).join(', ');
  const one = (s, first) => {
    const reps = Number(s.reps) || 0;
    const kg = Number(s.weight) || 0;
    if (!kg) return `${reps}회`;
    return first ? `${kg}kg×${reps}` : `${kg}×${reps}`;
  };
  // 드롭세트는 "60kg×10↘50×8↘40×6"처럼 한 세트로 이어 쓴다
  return w.sets.map((s, i) => (s.warmup ? 'W' : '') + [one(s, i === 0), ...dropsOf(s).map((d) => one(d, false))].join('↘')).join(', ');
}

function dayBurn(date) {
  const d = state.days[date];
  if (!d) return 0;
  const weight = bodyWeight(date);
  return d.workouts.reduce((s, w) => s + burnOf(w, weight), 0);
}
// 운동을 한 날인지 (세트가 하나라도 있는 날)
function didWorkout(date) {
  return (state.days[date]?.workouts?.length || 0) > 0;
}
// 오늘(또는 어제)부터 거꾸로 세는 연속 운동 일수.
// 오늘 아직 안 했어도 어제까지 이어온 기록은 살아 있는 것으로 본다.
function workoutStreak(from = todayStr()) {
  let start = from;
  if (!didWorkout(start)) {
    start = shiftDate(from, -1);
    if (!didWorkout(start)) return 0;
  }
  let n = 0;
  for (let d = start; didWorkout(d); d = shiftDate(d, -1)) n += 1;
  return n;
}
// 이번 주(월요일 시작) 운동한 날 수
function weekStart(date = currentDate) {
  const d = new Date(date + 'T00:00:00');
  const back = (d.getDay() + 6) % 7;      // 월요일을 0으로
  return shiftDate(date, -back);
}
function weeklyCount(date = currentDate) {
  const start = weekStart(date);
  let n = 0;
  for (let i = 0; i < 7; i++) if (didWorkout(shiftDate(start, i))) n += 1;
  return n;
}
// 그 부위를 마지막으로 한 날 (보고 있는 날 이전까지)
function lastPartDay(part, before = currentDate) {
  for (const date of Object.keys(state.days).filter((d) => d <= before).sort().reverse()) {
    if (state.days[date].workouts.some((w) => partOf(w.name) === part)) return date;
  }
  return null;
}
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}
function restText(date) {
  if (!date) return '안 함';
  const n = daysBetween(date, currentDate);
  return n === 0 ? '오늘' : n === 1 ? '어제' : `${n}일 전`;
}

// 최근 N일 부위별 세트 수
function partBalance(days = range, endDate = currentDate) {
  const tally = new Map(PART_ORDER.map((p) => [p, 0]));
  for (let i = 0; i < days; i++) {
    const d = state.days[shiftDate(endDate, -i)];
    d?.workouts?.forEach((w) => {
      const n = countedSets(w).length;
      tally.set(partOf(w.name), (tally.get(partOf(w.name)) || 0) + n);
    });
  }
  return [...tally].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
}

function dayIntake(d) {
  return d.meals.reduce((s, m) => s + nonNeg(m.kcal), 0);
}
function dayProtein(d) {
  return Math.round(d.meals.reduce((s, m) => s + nonNeg(m.protein), 0));
}
// ---------- 하루 목표 (다이어트·유지·벌크업) ----------
// 사용자가 목표 숫자를 직접 적는 대신 종류만 고르면 계산하게 해 달라고 했다.
// 칼로리 목표 = 기초대사 × 1.2(운동을 뺀 하루 생활) ± 조정. 운동으로 쓴 칼로리는 그날그날 더해 준다(남은 칼로리 = 목표 + 소모 − 섭취).
// 단백질 = 체중 × g/kg (근력 운동 하는 사람 권장 1.6~2.2g 안에서, 감량 땐 근육을 지키려고 높게).
const GOAL_MODES = {
  cut: { label: '다이어트', kcal: -500, protein: 2.0 },
  keep: { label: '유지', kcal: 0, protein: 1.6 },
  bulk: { label: '벌크업', kcal: 300, protein: 1.8 },
  custom: { label: '직접' },
};
const GOAL_ACTIVITY = 1.2;
function goalMode() {
  const m = state.profile.goalMode;
  if (typeof m === 'string' && Object.hasOwn(GOAL_MODES, m)) return m;
  return Number(state.profile.goal) > 0 || Number(state.profile.proteinGoal) > 0 ? 'custom' : 'keep';   // 예전에 직접 적어 둔 값은 그대로
}
// 기초대사: 성별·나이·키가 있으면 Mifflin-St Jeor, 없으면 체중 × 22로 어림(보통 체격이면 몇 % 안에서 맞는다)
function bmrInfo(date = currentDate) {
  const w = bodyWeight(date);
  const b = state.profile.body || {};
  const age = Number(b.age);
  const h = Number(b.height);
  if ((b.sex === 'm' || b.sex === 'f') && age > 0 && h > 0) {
    return { bmr: Math.round(10 * w + 6.25 * h - 5 * age + (b.sex === 'm' ? 5 : -161)), exact: true, w };
  }
  return { bmr: Math.round(w * 22), exact: false, w };
}
function kcalGoal(date = currentDate) {
  const mode = goalMode();
  if (mode === 'custom') return Number(state.profile.goal) > 0 ? Number(state.profile.goal) : 0;
  const { bmr } = bmrInfo(date);
  const base = bmr * GOAL_ACTIVITY + GOAL_MODES[mode].kcal;
  return Math.round(Math.max(bmr, base) / 10) * 10;   // 기초대사보다는 안 내린다
}
function proteinGoal(date = currentDate) {
  const mode = goalMode();
  if (mode === 'custom') {
    const g = Number(state.profile.proteinGoal);
    return g > 0 ? g : Math.round(bodyWeight(date) * GOAL_MODES.keep.protein);
  }
  return Math.round(bodyWeight(date) * GOAL_MODES[mode].protein);
}

// ---------- 실행취소 ----------
// 지우기 직전 상태를 통째로 들고 있다가 되돌린다. 개인용 기록이라 크기가 작아 이 방식이 가장 단순하다.
let undoSnapshot = null;
let undoTimer = null;
// 사진은 되돌리기로 살릴 수 없으니 바로 지우지 않고, 되돌릴 수 없게 된 뒤에 지운다.
let photosToDrop = [];
// 식판 사진은 여러 식단 줄이 나눠 갖는다 — 한 줄을 지웠다고 사진을 버리면 남은 줄의 사진이 사라진다
function photoStillUsed(photoId, exceptMealId) {
  if (!photoId) return false;
  return Object.values(state.days).some((d) => (d.meals || []).some((m) => m.photo === photoId && m.id !== exceptMealId)
    || (Array.isArray(d.bodyPhotos) ? d.bodyPhotos : []).some((p) => p?.id === photoId));
}
function dropPhotosNow() {
  photosToDrop.forEach((id) => deletePhoto(id));
  photosToDrop = [];
}

function pushUndo(label) {
  dropPhotosNow();              // 앞 기록은 이제 되돌릴 수 없으니 그 사진은 정리
  undoSnapshot = JSON.stringify(state);
  $('#undoText').textContent = label;
  $('#undoBar').hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndo, 7000);
}
function hideUndo() {
  clearTimeout(undoTimer);
  $('#undoBar').hidden = true;
  undoSnapshot = null;
  dropPhotosNow();              // 되돌릴 기회가 끝났으니 사진도 정리
}
function undo() {
  if (!undoSnapshot) return;
  photosToDrop = [];            // 되살리므로 사진은 그대로 둔다
  state = JSON.parse(undoSnapshot);
  save();
  hideUndo();
  applyTheme();
  render();
}

// ---------- 화면 꺼짐 방지 ----------
// 운동하는 동안 폰이 꺼지면 세트마다 다시 켜야 한다. 세션이 도는 동안만 붙잡는다.
// 화면을 가리면 브라우저가 알아서 풀어버리므로 돌아올 때 다시 잡아야 한다.
let wakeLock = null;

async function keepScreenOn(on) {
  if (!('wakeLock' in navigator)) return;
  try {
    if (on) {
      if (wakeLock) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; renderSession(); });
    } else if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;             // 배터리 절약 모드 등에서는 거절당한다
  }
  renderSession();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && sessionOn()) keepScreenOn(true);
});

// ---------- 운동 세션 (전체 시간) ----------
// 시작을 누르면 그 날에 시작 시각을 적어두고, 끝내면 분으로 바꿔 저장한다.
let sessionTicker = null;

function sessionOn() {
  return Number(day().sessionStart) > 0;
}
// 운동 한 번이 이보다 길면 "끝내기"를 잊은 것으로 본다. 실제로 10/12에 시작만 누르고 46일 뒤에 끝내서 66,399분이 쌓였다.
const MAX_SESSION_MIN = 4 * 60;
function toggleSession() {
  const d = day();
  if (sessionOn()) {
    let mins = Math.max(1, Math.round((Date.now() - d.sessionStart) / 60000));
    if (mins > MAX_SESSION_MIN) {
      // 잊었으면 그 날 마지막으로 끝낸 세트까지만 센다. 그것도 없거나 이상하면 안 더한다(시간은 세트 수로 추정된다).
      const lastSet = Math.max(0, ...d.workouts.flatMap((w) => w.sets.map((s) => Number(s.doneAt) || 0)));
      const upto = Math.round((lastSet - d.sessionStart) / 60000);
      mins = upto > 0 && upto <= MAX_SESSION_MIN ? upto : 0;
    }
    if (mins) d.sessionMin = (Number(d.sessionMin) || 0) + mins;
    d.sessionStart = null;
    keepScreenOn(false);
  } else {
    d.sessionStart = Date.now();
    keepScreenOn(true);
  }
  save();
  renderSession();
  renderWorkouts();
}
// "지금" 탭은 폼만 있어서 넣은 게 어디로 갔는지 안 보인다. 한 줄로 알려 주고 누르면 운동 탭으로.
function renderNowAdded() {
  const el = $('#nowAdded');
  if (!el) return;
  const ws = day().workouts;
  el.hidden = !ws.length;
  if (!ws.length) return;
  const names = ws.map((w) => w.name).join(' · ');
  el.innerHTML = `<b>오늘 ${ws.length}종</b><span>${esc(names)}</span>`;
}

// 운동 시간은 三 메뉴의 "운동 시간" 창에서 잰다(운동 탭에 카드로 두니 자리만 먹었다 — 사용자 요구).
// 창을 닫아도 계속 재고, 도는 동안은 三 버튼에 점을 찍는다(10/12처럼 끄는 걸 잊지 않게).
function sessionSeconds(d = state.days[currentDate]) {
  const done = (Number(d?.sessionMin) || 0) * 60;
  const live = Number(d?.sessionStart) > 0 ? Math.max(0, Math.floor((Date.now() - d.sessionStart) / 1000)) : 0;
  return done + live;
}
function clockText(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function renderSession() {
  const d = state.days[currentDate];
  const running = Number(d?.sessionStart) > 0;
  const total = Math.floor(sessionSeconds(d) / 60);
  renderMenuDot();
  $('#menuTimerText').textContent = running ? `재는 중 · ${total}분` : (total ? `${fmtDate(currentDate)} ${total}분` : '');
  renderTimer();

  clearInterval(sessionTicker);
  if (running) sessionTicker = setInterval(renderSession, 20000);
  else if (wakeLock && !sessionOn()) keepScreenOn(false);
}

// 시계: 바깥 호 = 한 시간 중 몇 분째, 바늘 = 초. 읽는 건 아래 숫자로 (시계는 한눈에 "돌고 있다"를 보여 주는 용도)
let timerTick = null;
function buildDial() {
  const svg = $('#timerDial');
  if (svg.childElementCount) return;
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const major = i % 5 === 0;
    return `<line class="${major ? 'dial-tick major' : 'dial-tick'}" x1="120" y1="${major ? 24 : 28}" x2="120" y2="34" transform="rotate(${i * 6} 120 120)"/>`;
  }).join('');
  const nums = [[0, '60'], [15, '15'], [30, '30'], [45, '45']].map(([m, t]) => {
    const a = (m * 6 - 90) * Math.PI / 180;
    return `<text class="dial-num" x="${(120 + 70 * Math.cos(a)).toFixed(1)}" y="${(120 + 70 * Math.sin(a)).toFixed(1)}">${t}</text>`;
  }).join('');
  svg.innerHTML = `<circle class="dial-face" cx="120" cy="120" r="112"/>
    <circle class="dial-track" cx="120" cy="120" r="104"/>
    <circle class="dial-arc" id="dialArc" cx="120" cy="120" r="104" pathLength="60" stroke-dasharray="0 60" transform="rotate(-90 120 120)"/>
    ${ticks}${nums}
    <g id="dialHand"><line class="dial-hand" x1="120" y1="136" x2="120" y2="40"/></g>
    <circle class="dial-pin" cx="120" cy="120" r="7"/><circle class="dial-pin-in" cx="120" cy="120" r="2.5"/>`;
}
function renderTimer() {
  if ($('#timerSheet').hidden) return;
  buildDial();
  const d = state.days[currentDate];
  const running = Number(d?.sessionStart) > 0;
  const sec = sessionSeconds(d);
  document.getElementById('dialHand').setAttribute('transform', `rotate(${(sec % 60) * 6} 120 120)`);
  document.getElementById('dialArc').setAttribute('stroke-dasharray', `${((sec / 60) % 60).toFixed(2)} 60`);
  $('#timerSheet').classList.toggle('running', running);
  $('#timerClock').textContent = clockText(sec);
  const btn = $('#sessionBtn');
  btn.innerHTML = running ? `${ic('stop')}운동 끝내기` : `${ic('play')}${sec ? '이어서 재기' : '운동 시작'}`;
  btn.classList.toggle('primary', !running);
  btn.classList.toggle('running', running);
  const when = currentDate === todayStr() ? '오늘' : fmtDate(currentDate);
  $('#sessionText').innerHTML = running
    ? `${when} 운동 중${wakeLock ? ' · <span class="tip">화면 안 꺼짐</span>' : ''}`
    : (sec ? `${when} ${Math.floor(sec / 60)}분 운동했어요` : '시작을 누르면 시간을 재요');
  clearInterval(timerTick);
  if (running) timerTick = setInterval(renderTimer, 1000);   // 창이 열려 있고 도는 동안만 1초마다
}
function openMenu() {
  renderSession();
  renderMenuNotes();
  $('#menuSheet').hidden = false;
  layerOpened('menu');
}
// 三 버튼의 점: 운동 시간이 도는 중(초록) 또는 동기화·드라이브 저장이 끊김(빨강).
// 동기화 카드가 메뉴 속으로 들어가서, 끊긴 걸 밖에서 알 길이 이것뿐이다(조용히 넘어가면 저장된 줄 안다).
function renderMenuDot() {
  const running = Number(state.days[currentDate]?.sessionStart) > 0;
  const trouble = typeof syncTrouble === 'function' ? syncTrouble() : '';
  const dot = $('#menuDot');
  dot.hidden = !running && !trouble;
  dot.classList.toggle('warn', !!trouble);
}
// 메뉴 항목 밑 작은 글: 마지막 체중, 마지막 사본(끊겼으면 빨갛게)
function renderMenuNotes() {
  const last = weightEntries().at(-1);
  const fat = bodyEntries('fat').at(-1);
  $('#menuWeightText').textContent = last ? `${last.weight}kg · ${fat ? `체지방 ${fat.value}%` : fmtDate(last.date)}` : (fat ? `체지방 ${fat.value}%` : '');
  const trouble = typeof syncTrouble === 'function' ? syncTrouble() : '';
  const copy = lastCopyAt();
  const el = $('#menuDataText');
  el.textContent = trouble || (copy ? `마지막 사본 ${fmtAgo(copy)}` : '아직 사본 없음');
  el.classList.toggle('warn-text', !!trouble);
  renderMenuDot();
}
// 체중·1RM 추이: 기록 탭 아래에 있던 카드를 메뉴로 옮겼다. 기간(7/30/90일)은 기록 탭과 같은 range를 쓴다
function syncRangeSeg() {
  document.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('on', Number(b.dataset.range) === range));
}
function openChartSheet(name) {
  syncRangeSeg();
  if (name === 'weight') renderBodyPanel(); else renderLiftChart();
  $(`#${name}Sheet`).hidden = false;
  layerOpened(name);
}
function closeChartSheet(name, fromPop = false) {
  if ($(`#${name}Sheet`).hidden) return;
  $(`#${name}Sheet`).hidden = true;
  layerClosed(name, fromPop);
}
function openData() {
  renderSync();
  renderSafetyStatus();
  $('#dataSheet').hidden = false;
  layerOpened('data');
}
function closeData(fromPop = false) {
  if ($('#dataSheet').hidden) return;
  $('#dataSheet').hidden = true;
  layerClosed('data', fromPop);
}
function closeMenu(fromPop = false) {
  if ($('#menuSheet').hidden) return;
  $('#menuSheet').hidden = true;
  layerClosed('menu', fromPop);
}
// 메뉴에서 항목을 고르면 메뉴가 쓰던 history 칸을 그 창이 이어 쓴다.
// 닫으며 back()을 부르고 바로 push하면 back이 나중에 돌아 새 칸을 지워 버려, 다음 뒤로가기에 앱이 꺼졌다.
function menuTo(name) {
  if ($('#menuSheet').hidden) return;
  $('#menuSheet').hidden = true;
  const at = layers.indexOf('menu');
  if (at < 0) return;
  layers[at] = name;                 // 뒤이어 부르는 layerOpened(name)은 이미 있으니 그냥 지나간다
  try { history.replaceState({ layer: name }, ''); } catch { /* file:// 등 */ }
}
function openTimer() {
  $('#timerSheet').hidden = false;
  layerOpened('timer');
  renderTimer();
}
function closeTimer(fromPop = false) {
  if ($('#timerSheet').hidden) return;
  $('#timerSheet').hidden = true;
  clearInterval(timerTick);
  layerClosed('timer', fromPop);
}

// ---------- 휴식 타이머 ----------
let restTimer = null;
let restEndAt = 0;        // 끝나는 시각(ms). 1초씩 빼면 화면이 꺼졌을 때 브라우저가
                          // setInterval을 늦춰서 타이머가 실제보다 느려진다.
function restLeft() {
  return Math.max(0, Math.ceil((restEndAt - Date.now()) / 1000));
}
// ---------- 운동마다 쉬는 시간 ----------
// 사용자: "시간 칸은 없어도 되고 쉬는 시간 타이머가 있으면 좋겠다". 스쿼트는 3분, 컬은 1분처럼 운동마다 다르니
// 운동에 w.rest(초, 0 = 타이머 끄기)를 두고, 안 정했으면 그 운동을 마지막으로 했을 때 값 → 기본 휴식(profile.restSec).
const REST_CHOICES = [0, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240, 300];
function restLabel(sec) {
  if (!sec) return '끄기';
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m}분${s ? ` ${s}초` : ''}` : `${s}초`;
}
function validRest(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 3600) : null;
}
// 이 운동을 마지막으로 했을 때 정한 휴식, 없으면 기본 휴식
function restFor(name) {
  const key = metKey(name);
  if (key) {
    for (const date of Object.keys(state.days).sort().reverse()) {
      for (const w of state.days[date].workouts) {
        const r = validRest(w.rest);
        if (r != null && metKey(w.name) === key) return r;
      }
    }
  }
  return Number(state.profile.restSec) || DEFAULT_PROFILE.restSec;
}
function restOf(w) {
  return validRest(w?.rest) ?? restFor(w?.name);
}
// 화면 아래 ⏱ 버튼이 쓸 운동: 방금 완료한 세트의 운동 → 아직 다 안 한 첫 운동 → 마지막 운동
function restTarget(d = day()) {
  return lastDoneSet(d)?.w ?? d.workouts.find((w) => w.sets.some((s) => !s.done)) ?? d.workouts.at(-1) ?? null;
}
// ⏱ 버튼에 들어가는 시간. **운동 폼에 적고 있는 운동이 먼저다** (사용자: "내가 벤치프레스를 하는 중이면
// 입력하는 창에 벤치프레스가 있잖아, 그 휴식시간이 기본으로 들어가고 운동이 바뀌면 타이머 시간도 바뀐다").
// 폼이 비었으면 예전처럼 카드에서 찾는다(restTarget). 끄기(0)면 기본 휴식.
function restFabSec(d = day()) {
  const name = $('#exName')?.value.trim();
  if (name) {
    const sec = validRest(Number($('#exRest')?.value)) ?? restFor(name);
    if (sec) return sec;
  } else {
    const w = restTarget(d);
    if (w && restOf(w)) return restOf(w);
  }
  return Number(state.profile.restSec) || DEFAULT_PROFILE.restSec;
}
// 사용자: "타이머가 어딨는지 모르겠다". 세트 완료(카드 속 세트 번호)로만 켜지면 모르고 지나간다.
// 화면 아래에 늘 ⏱ 버튼을 띄우고, 누르면 휴식 바(카운트다운)로 바뀐다. 운동이 없으면 기본 휴식.
function renderRestFab() {
  const fab = $('#restFab');
  const running = !!restEndAt;
  // 사용자: "타이머는 항시 있는 걸로". 운동을 넣기 전·다른 탭·지난 날짜에서도 늘 띄운다
  // (예전엔 오늘·운동 탭·운동이 있을 때만 띄워서, 운동을 넣기 전이나 날짜가 어긋나면 "없어졌다").
  fab.hidden = running;
  document.body.classList.add('has-dock');   // 아래 바에 가려지는 만큼 화면 아래를 띄운다
  if (running) return;
  const sec = restFabSec();
  fab.dataset.sec = sec;
  $('#restFabTime').textContent = mmss(sec);
}
// 세트를 끝냈을 때: 그 운동의 휴식으로 (끄기면 켜지 않는다)
function restAfter(w) {
  const sec = restOf(w);
  if (sec > 0) startRest(sec);
}
function restOptions(value) {
  const list = [...new Set([...REST_CHOICES, value])].filter((v) => v != null).sort((a, b) => a - b);
  return list.map((v) => `<option value="${v}" ${v === value ? 'selected' : ''}>${restLabel(v)}</option>`).join('');
}
function startRest(sec = Number(state.profile.restSec) || 90) {
  restEndAt = Date.now() + sec * 1000;
  saveUi();
  $('#restBar').hidden = false;
  renderRestFab();
  drawRest();
  clearInterval(restTimer);
  restTimer = setInterval(() => {
    drawRest();
    if (Date.now() >= restEndAt) { stopRest(); alarm(); }
  }, 250);
}
function stopRest() {
  clearInterval(restTimer);
  restTimer = null;
  restEndAt = 0;
  $('#restBar').hidden = true;
  saveUi();
  renderRestFab();
}
function drawRest() {
  const left = restLeft();
  $('#restTime').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const big = document.getElementById('focusRestTime');
  if (big) big.textContent = mmss(left);
  $('#restBar').classList.toggle('almost', left <= 10);
}
// 화면을 다시 켰을 때 남은 시간을 바로 맞춰 보여준다
document.addEventListener('visibilitychange', () => { if (!document.hidden && restTimer) drawRest(); });
// 파일 없이 소리를 내기 위해 WebAudio로 짧은 삐 소리를 만든다. 막혀 있으면 조용히 넘어간다.
function alarm() {
  navigator.vibrate?.([200, 100, 200]);
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    osc.start();
    osc.stop(ctx.currentTime + 0.6);
    setTimeout(() => ctx.close(), 1000);
  } catch { /* 소리를 못 내도 기능은 계속 동작해야 한다 */ }
}

// ---------- 렌더링 ----------
function render() {
  $('#date').value = currentDate;
  $('#todayBtn').hidden = currentDate === todayStr();
  renderMeals();
  renderWorkouts();
  renderHistory();
  renderSuggestions();
  renderSplit();
  renderPlan();
  renderRoutines();
  renderSession();
  renderSync();
  updateExHint();
  renderRestFab();
  const note = $('#dayNote');
  if (document.activeElement !== note) note.value = day().note ?? '';
  renderNowAdded();
  renderSafety();
  if (scan) renderScan();             // 열어 둔 검토 화면도 같이 갱신 (되돌리기·날짜가 바뀌어도 맞게)
  if (exSheetName) renderExSheet();   // 열어 둔 상세도 같이 갱신 (안 하면 방금 적은 세트가 안 보인다)
  if (!$('#weightSheet').hidden) renderBodyPanel();   // 되돌리기·동기화로 바뀌어도 맞게
}

function renderMeals() {
  const d = day();
  const meals = d.meals;
  const total = dayIntake(d);
  const burn = dayBurn(currentDate);
  const parts = [];
  if (meals.length) parts.push(`오늘 ${meals.length}개 · 총 ${total} kcal`);
  if (burn) parts.push(`운동 ${burn} kcal`);
  $('#mealSummary').textContent = parts.join(' · ');

  renderGoal();
  renderWater();
  renderMyFoods();

  $('#mealList').innerHTML = MEAL_ORDER.map((type) => {
    const list = meals.filter((m) => m.type === type);
    if (!list.length) return '';
    const sub = list.reduce((s, m) => s + (Number(m.kcal) || 0), 0);
    const subP = Math.round(list.reduce((s, m) => s + (Number(m.protein) || 0), 0));
    return `<div class="card"><h3 class="meal-head">${type} <span class="muted">${sub ? sub + ' kcal' : ''}${subP ? ` · 단백질 ${subP}g` : ''}</span>
      ${list.length >= 2 ? `<button type="button" class="link-btn set-save" data-save-meal-set="${type}">세트로 저장</button>` : ''}</h3>
      ${list.map((m) => `<div class="item">
        ${m.photo ? `<span class="photo-wrap"><img data-photo="${esc(m.photo)}" alt="" loading="lazy"></span>` : ''}
        <div class="grow">${esc(m.name)} <span class="muted">${esc(m.amount)}${m.kcal ? ' · ' + m.kcal + ' kcal' : ''}${m.protein ? ' · 단백질 ' + m.protein + 'g' : ''}</span></div>
        <button class="del move-btn" data-move-meal="${m.id}" aria-label="다른 날로 옮기기" title="다른 날로 옮기기">${ic('cal')}</button>
        <button class="del" data-del-meal="${m.id}" aria-label="삭제">✕</button>
      </div>`).join('')}</div>`;
  }).join('');

  fillPhotos($('#mealList'));   // 사진은 IndexedDB에 있어서 그린 뒤에 채운다
}

// 많이 먹은 순서대로. 같은 음식은 가장 최근에 적은 양·칼로리를 쓴다.
function favoriteFoods(limit = Infinity) {
  // 음식 이름이 그대로 키가 되므로 Map을 쓴다.
  // 일반 객체면 "constructor" 같은 이름이 프로토타입을 건드려 집계가 어긋난다.
  const tally = new Map();
  Object.keys(state.days).sort().forEach((date) => {
    state.days[date].meals.forEach((m) => {
      const key = foodName(m.name);
      if (!key) return;
      const cur = tally.get(key) ?? { count: 0, meal: m };
      tally.set(key, { count: cur.count + 1, meal: m });
    });
  });
  return [...tally.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

// 하루 목표 카드: 종류 탭 → 오늘 먹은 것 vs 목표(칼로리·단백질 막대) → 지난 7일 평균 → 계산 근거·내 정보.
// 숫자 칸(#goalForm)은 치는 동안 다시 그리지 않는다(입력이 끊긴다). 막대(#goalBars)는 언제든 다시 그린다.
let goalMeOpen = false;      // "내 정보"를 펼쳐 뒀는지 (다시 그려도 유지)
function goalWeek(date = currentDate) {
  let n = 0, kcal = 0, prot = 0, allow = 0;
  for (let i = 1; i <= 7; i++) {
    const dt = shiftDate(date, -i);
    const d = state.days[dt];
    if (!d?.meals?.length) continue;   // 안 적은 날까지 나누면 평균이 엉뚱해진다
    n += 1;
    kcal += dayIntake(d);
    prot += dayProtein(d);
    allow += kcalGoal(dt) + dayBurn(dt);
  }
  return n ? { n, kcal: Math.round(kcal / n), prot: Math.round(prot / n), diff: Math.round((kcal - allow) / n) } : null;
}
function goalBarHtml(label, eaten, goal, unit, extra = '') {
  const pct = goal > 0 ? Math.min(100, Math.round(eaten / goal * 100)) : 0;
  const left = goal - eaten;
  const over = goal > 0 && left < 0;
  return `<div class="goal-meter${over ? ' over' : ''}">
      <div class="bar-head"><span>${label}</span><strong>${eaten.toLocaleString()} <small>/ ${goal.toLocaleString()} ${unit}</small></strong></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <p class="goal-left">${goal > 0 ? (over ? `${(-left).toLocaleString()} ${unit} 넘음` : `${left.toLocaleString()} ${unit} 남음`) : ''}${extra}</p>
    </div>`;
}
function renderGoal() {
  const mode = goalMode();
  $('#goalSeg').innerHTML = Object.entries(GOAL_MODES).map(([k, m]) =>
    `<button type="button" role="tab" data-goal-mode="${k}" class="${k === mode ? 'on' : ''}" aria-selected="${k === mode}">${m.label}</button>`).join('');
  renderGoalBars();
  const form = $('#goalForm');
  if (form.contains(document.activeElement) && document.activeElement.matches('input')) return;
  const b = state.profile.body || {};
  const { bmr, exact, w } = bmrInfo();
  let basis;
  if (mode === 'custom') {
    basis = `<div class="row goal-inputs">
        <label>칼로리 (kcal)<input data-goal-field="goal" type="number" inputmode="numeric" min="0" step="50" value="${Number(state.profile.goal) || ''}" placeholder="${kcalGoalFor('keep')}"></label>
        <label>단백질 (g)<input data-goal-field="proteinGoal" type="number" inputmode="numeric" min="0" step="5" value="${Number(state.profile.proteinGoal) || ''}" placeholder="${Math.round(w * GOAL_MODES.keep.protein)}"></label>
      </div>`;
  } else {
    const m = GOAL_MODES[mode];
    const adj = m.kcal ? ` ${m.kcal > 0 ? '+' : '−'} ${Math.abs(m.kcal)}` : '';
    const floored = bmr * GOAL_ACTIVITY + m.kcal < bmr;
    basis = `<p class="goal-basis">기초대사 ${bmr.toLocaleString()}${exact ? '' : '(체중으로 어림)'} × ${GOAL_ACTIVITY}${adj}${floored ? ' → 기초대사 아래로는 안 내림' : ''}
      · 단백질 ${w}kg × ${m.protein}g</p>`;
  }
  const sexLabel = { m: '남', f: '여' }[b.sex];
  const me = sexLabel && Number(b.age) > 0 && Number(b.height) > 0 ? `${sexLabel} · ${b.age}세 · ${b.height}cm` : '내 정보 넣기 (성별·나이·키)';
  form.innerHTML = `${basis}
    <details class="goal-me"${goalMeOpen ? ' open' : ''}>
      <summary>${esc(me)}</summary>
      <div class="goal-me-body">
        <div class="seg goal-sex">${[['m', '남'], ['f', '여']].map(([k, t]) => `<button type="button" data-goal-sex="${k}" class="${b.sex === k ? 'on' : ''}">${t}</button>`).join('')}</div>
        <label>나이<input data-goal-field="age" type="number" inputmode="numeric" min="10" max="100" value="${Number(b.age) || ''}" placeholder="세"></label>
        <label>키<input data-goal-field="height" type="number" inputmode="numeric" min="100" max="230" value="${Number(b.height) || ''}" placeholder="cm"></label>
      </div>
    </details>`;
  form.querySelector('.goal-me').addEventListener('toggle', (e) => { goalMeOpen = e.target.open; });
}
function kcalGoalFor(mode) {
  const { bmr } = bmrInfo();
  return Math.round(Math.max(bmr, bmr * GOAL_ACTIVITY + (GOAL_MODES[mode].kcal || 0)) / 10) * 10;
}
function renderGoalBars() {
  const d = day();
  const goal = kcalGoal();
  const burn = dayBurn(currentDate);
  const week = goalWeek();
  $('#goalNote').textContent = goal ? `${goal.toLocaleString()} kcal · 단백질 ${proteinGoal()}g` : '';
  $('#goalBars').innerHTML = (goal
    ? goalBarHtml('칼로리', dayIntake(d), goal + burn, 'kcal', burn ? ` · 운동 +${burn} 포함` : '')
    : '<p class="goal-left">목표 칼로리를 적어 주세요.</p>') +
    goalBarHtml('단백질', dayProtein(d), proteinGoal(), 'g') +
    (week ? `<p class="goal-week">지난 7일 평균 <b>${week.kcal.toLocaleString()} kcal</b>${goal ? ` · 목표보다 ${Math.abs(week.diff).toLocaleString()} ${week.diff > 0 ? '많이' : '적게'}` : ''} · 단백질 ${week.prot}g <span>(기록한 ${week.n}일)</span></p>` : '');
}

function renderWater() {
  const cups = Number(day().water) || 0;
  const goal = Number(state.profile.waterGoal) || 8;
  $('#waterRow').innerHTML = `
    <div class="bar-head"><span>물</span><strong>${cups} / ${goal}잔</strong></div>
    <div class="cups">
      ${Array.from({ length: goal }, (_, i) => `<span class="cup ${i < cups ? 'on' : ''}"></span>`).join('')}
    </div>
    <div class="row water-btns">
      <button data-water="-1" aria-label="한 잔 빼기">−</button>
      <button data-water="1" class="primary">${ic('drop')}한 잔 마심</button>
    </div>`;
}

function renderMyFoods() {
  const foods = Object.entries(state.profile.foods || {});
  const sets = mealSets();
  $('#myFoods').innerHTML = (sets.length
    ? `<div class="card"><h3>끼니 세트</h3>
        ${sets.map((s) => `<div class="item">
          <div class="grow">${esc(s.name)} <span class="muted">${s.items.map((it) => esc(it.name)).join(', ')} · ${setKcal(s)} kcal</span></div>
          <button class="del" data-del-meal-set="${esc(s.id)}" aria-label="${esc(s.name)} 세트 지우기">✕</button>
        </div>`).join('')}</div>`
    : '') + (foods.length
    ? `<div class="card"><h3>내가 등록한 음식</h3>
        ${foods.map(([key, f]) => `<div class="item">
          <div>${esc(key)} <span class="muted">100g당 ${f.kcal100} kcal${f.protein ? ` · 단백질 ${f.protein}g` : ''}</span></div>
          <button class="del" data-del-food="${esc(key)}" aria-label="삭제">✕</button>
        </div>`).join('')}</div>`
    : '');
  renderMealSets();
}

// ---------- 끼니 세트 ----------
// 아침이 늘 "그릭요거트+바나나+커피"면 한 번 눌러 끼니째 넣는다 (사용자: 식단은 적는 게 귀찮아서 안 하게 된다).
// profile.mealSets = [{ id, name, items: [{ name, amount, kcal, protein }] }] — 끼니는 넣을 때 폼에서 고른 것.
// 칼로리는 저장할 때 값 그대로 (직접 고친 칼로리도 살린다).
function mealSets() {
  return Array.isArray(state.profile.mealSets)
    ? state.profile.mealSets.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.items) && s.items.length)
    : [];
}
function setKcal(s) {
  return s.items.reduce((n, it) => n + nonNeg(it.kcal), 0).toLocaleString();
}
function renderMealSets() {
  const sets = mealSets();
  const box = $('#mealSets');
  box.hidden = !sets.length;
  box.innerHTML = sets.map((s) => `<button type="button" class="set-chip" data-use-meal-set="${esc(s.id)}">${esc(s.name)}<small>${setKcal(s)} kcal</small></button>`).join('');
}
function saveMealSet(type) {
  const list = day().meals.filter((m) => m.type === type);
  if (list.length < 2) return false;
  const guess = list.slice(0, 2).map((m) => m.name).join('+') + (list.length > 2 ? ` 외 ${list.length - 2}` : '');
  const name = (prompt('세트 이름', guess) ?? '').trim();
  if (!name) return false;
  const items = list.map((m) => ({ name: m.name, amount: m.amount || '', kcal: nonNeg(m.kcal) || null, protein: nonNeg(m.protein) || null }));
  // 같은 이름이면 새 내용으로 바꾼다 (세트를 고치는 방법)
  state.profile.mealSets = [...mealSets().filter((s) => s.name !== name), { id: uid(), name, items }];
  return true;
}
function useMealSet(id) {
  const set = mealSets().find((s) => s.id === id);
  if (!set) return false;
  const type = $('#mealType').value;
  pushUndo(`'${set.name}' ${type}에 넣음`);      // 잘못 눌렀으면 되돌리기
  set.items.forEach((it) => day().meals.push({ id: uid(), type, name: it.name, amount: it.amount || '', kcal: it.kcal ?? null, protein: it.protein ?? null, photo: null }));
  return true;
}

// 오운완 카드를 띄울 날: 운동이 있고, 완료한 세트가 있거나 지난 날짜(체크를 안 쓰는 사람도 있다)
function canShareDay(date) {
  const ws = state.days[date]?.workouts || [];
  if (!ws.length) return false;
  return ws.some((w) => w.sets.some((s) => s.done)) || date < todayStr();
}

function renderWorkouts() {
  const workouts = day().workouts;
  $('#shareDayBtn').hidden = !canShareDay(currentDate);
  const weight = bodyWeight();
  const totalSets = workouts.reduce((s, w) => s + workSets(w).length, 0);
  const done = workouts.reduce((s, w) => s + doneCount(w), 0);
  const volume = workouts.reduce((s, w) => s + volumeOf(w, currentDate), 0);
  const totalMin = workouts.reduce((s, w) => s + minutesOf(w), 0);
  const burn = dayBurn(currentDate);
  const setText = done ? `${done}/${totalSets}세트 완료` : `${totalSets}세트`;

  $('#workoutSummary').textContent = workouts.length
    ? `운동 ${workouts.length}종 · ${setText}${volume ? ` · 볼륨 ${volume.toLocaleString()} kg` : ''} · ${totalMin}분 · 소모 ${burn} kcal`
    : '';

  renderBurn(workouts, weight, burn);

  const runs = ssRuns(workouts);
  const runOf = new Map(runs.flatMap((r) => r.map((w) => [w, r])));
  const justDone = lastDoneSet();   // 방금 완료한 세트 바로 아래에 "드롭" 버튼을 띄운다 (카드 맨 아래는 눈에 안 띈다)
  $('#workoutList').innerHTML = workouts.map((w, idx) => {
    const run = runOf.get(w);
    const ss = run.length > 1;
    const ssCls = ss ? ` ss ${run[0] === w ? 'ss-first' : ''} ${run.at(-1) === w ? 'ss-last' : ''}` : '';
    const next = workouts[idx + 1];
    const linked = next && runOf.get(next) === run && ss;
    // 묶기 버튼은 카드 사이마다 있어서, 접힌 카드만 늘어선 화면에서는 그것대로 잡음이 된다.
    // 둘 중 하나를 펼쳤을 때만 보여준다 (묶인 것은 카드 왼쪽 띠와 맨 위 태그로 이미 보인다).
    const linkRow = next && (exOpen.has(w.id) || exOpen.has(next.id))
      ? `<div class="ss-link ${linked ? 'on' : ''}">
      <button data-ss-link="${w.id}:${next.id}">${ic('link')}${linked ? '슈퍼세트 · 풀기' : '아래 운동과 슈퍼세트로 묶기'}</button></div>`
      : '';
    const vol = volumeOf(w, currentDate);
    const cardio = cardioMode(w);
    const done = doneCount(w);
    const { best: pr, prId } = exBest(w.name, currentDate);
    const prText = !pr ? ''
      : pr.rm ? `최고 ${pr.weight} kg × ${pr.reps}회 <span class="muted">(1RM ${pr.rm}kg)</span>`
      : `최고 ${pr.reps}회`;
    const isNewPr = prId === w.id;   // 예전 날짜의 최고를 넘긴 그 한 줄에만
    const last = lastRecord(w.name);
    const tip = overloadTip(w.name);
    const stall = plateauFor(w.name, tip);
    const rest = avgRest(w);
    const rmWeigh = prWeigher(w.name);
    const todayRm = Math.max(0, ...countedSets(w).map((x) => oneRM(rmWeigh(x), Number(x.reps) || 0)));
    // 접은 카드엔 이름과 세트 수만 (사용자: "주저리주저리 말고 종목·세트만, 누르면 열리게").
    // 속은 펼쳤을 때만 그린다 — 운동이 많은 날 세트 표를 다 그리면 그만큼 느려진다.
    const open = exOpen.has(w.id);
    const setCount = workSets(w).length;
    const body = !open ? '' : `<div class="ex-body">
    <details class="ex-meta" data-meta-id="${w.id}" ${exMetaOpen.has(w.id) ? 'open' : ''}>
      <summary>${burnOf(w, weight)} kcal${isEstimated(w) ? ' (추정)' : ''} · ${minutesOf(w)}분 · MET ${metOf(w.name)}${customMet(w.name) ? ' (직접)' : ''} · ${partOf(w.name)} <span class="muted">시간·휴식·MET·부위 고치기</span></summary>
      <div class="meta-inputs">
        <label class="inline">시간
          <input type="number" inputmode="numeric" min="0" step="1" value="${w.minutes ?? ''}"
                 placeholder="${countedSets(w).length * MIN_PER_SET}" data-minutes="${w.id}">분
        </label>
        <label class="inline" title="운동 강도. 직접 고치면 같은 이름의 운동에 모두 적용돼요.">MET
          <input type="number" inputmode="decimal" min="1" max="20" step="0.5" value="${metOf(w.name)}"
                 class="${customMet(w.name) ? 'custom' : ''}" data-met="${esc(w.name)}">
        </label>
        <label class="inline">휴식
          <select data-rest-sel="${w.id}">${restOptions(restOf(w))}</select>
        </label>
        ${customMet(w.name) ? `<button class="link-btn" data-reset-met="${esc(w.name)}" title="자동 추정값으로 되돌리기">↺ 자동(${autoMet(w.name)})</button>` : ''}
      </div>
      <div class="part-pick small">
        ${PICK_PARTS.map((p) => `<button class="part-chip ${partOf(w.name) === p ? 'on' : ''}"
          data-set-part="${esc(w.name)}" data-part="${p}">${p}</button>`).join('')}
      </div>
    </details>
    <input class="ex-note" type="text" placeholder="메모 (그립, 자세, 컨디션…)"
           value="${esc(w.note ?? '')}" data-ex-note="${w.id}">
    ${cardio ? cardioTableHtml(w) : `<div class="set-table">
      <div class="set-row head"><span>세트</span><span>중량(kg)</span><span>횟수</span><span></span></div>
      ${w.sets.map((s, i) => `<div class="set-row ${s.done ? 'done' : ''}">
        <button class="set-no ${s.warmup ? 'warm' : ''}" data-toggle="${w.id}:${i}" title="${s.warmup ? '워밍업 세트 (볼륨·기록에서 빠져요) · ' : ''}완료 표시">${s.warmup ? 'W' : setNo(w, i)}${s.done ? ' ✓' : ''}</button>
        <span class="stepper">
          <button data-step="${w.id}:${i}:weight:-1" aria-label="중량 줄이기">−</button>
          <input type="number" inputmode="decimal" min="0" step="0.5" value="${s.weight ?? ''}" placeholder="맨몸" data-edit="${w.id}:${i}:weight">
          <button data-step="${w.id}:${i}:weight:1" aria-label="중량 늘리기">+</button>
        </span>
        <span class="stepper">
          <button data-step="${w.id}:${i}:reps:-1" aria-label="횟수 줄이기">−</button>
          <input type="number" inputmode="numeric" min="0" value="${s.reps ?? ''}" data-edit="${w.id}:${i}:reps">
          <button data-step="${w.id}:${i}:reps:1" aria-label="횟수 늘리기">+</button>
        </span>
        <button class="del" data-del-set="${w.id}:${i}" aria-label="세트 삭제">✕</button>
      </div>${dropRowsHtml(w, i, s)}${justDone?.s === s ? `${s.warmup ? '' : rirPickHtml(w, i, s)}<button class="drop-inline" data-drop-add="${w.id}:${i}">↘ 무게 내려 이어 했으면 드롭 추가</button>` : ''}`).join('')}
    </div>
    ${plateLineHtml(w)}`}
    <div class="set-btns">
      <button data-add-set="${w.id}">+ 세트</button>
      ${cardio ? '' : `<button data-add-warmup="${w.id}" title="본 세트 앞에 가벼운 워밍업 세트를 넣어요 (볼륨·기록에서 빠져요)">+ 워밍업</button>
      <button data-drop-add="${w.id}" title="방금 완료한 세트에 무게를 내려 이어 한 것을 붙여요">↘ 드롭</button>`}
      <button class="rest-now" data-rest-now="${w.id}" title="휴식 타이머를 지금 켜요 (세트를 완료하면 저절로 켜져요)">${ic('timer')}${restOf(w) ? mmss(restOf(w)) : '휴식'}</button>
    </div>
    <p class="muted card-stats">${[done ? `${done}/${workSets(w).length}세트 완료` : '', cardio ? cardioSummary(w) : `볼륨 ${vol.toLocaleString()} kg`,
        todayRm ? `오늘 1RM ${todayRm}kg` : '', rest ? `휴식 ${mmss(rest)}` : ''].filter(Boolean).join(' · ')}</p>
    ${last ? `<div class="item pr">
      <span class="muted">↩ 지난번 ${fmtDate(last.date)}</span>
      <span class="muted">${setsText(last.workout)}</span>
    </div>${last.workout.note ? `<div class="item pr"><span class="muted"><span class="note-tag">메모</span> ${esc(last.workout.note)}</span></div>` : ''}` : ''}
    ${tip ? `<div class="item pr"><span class="tip">${overloadText(tip)}</span></div>` : ''}
    ${stall ? `<div class="item pr"><span class="tip stall">${plateauText(stall)}</span></div>` : ''}
    ${prText ? `<div class="item pr">
      <span>${prText}</span>
      <span class="${isNewPr ? 'new-pr' : 'muted'}">${isNewPr ? '신기록' : pr.date}</span>
    </div>` : ''}
    <div class="ex-foot">
      <span class="ex-links">
        <button class="link-btn" data-ex-detail="${esc(w.name)}">기록 보기</button>
        <button class="link-btn" data-move-ex="${w.id}">날짜 옮기기</button>
      </span>
      <span class="order">
        ${idx > 0 ? `<button data-move="${w.id}:-1" aria-label="위로" title="위로">↑</button>` : ''}
        ${idx < workouts.length - 1 ? `<button data-move="${w.id}:1" aria-label="아래로" title="아래로">↓</button>` : ''}
        <button class="del" data-del-workout="${w.id}" aria-label="삭제">✕</button>
      </span>
    </div>
    </div>`;
    return `<div class="card ex-card${ssCls}${open ? ' open' : ''}">
    ${ss && run[0] === w ? `<p class="ss-tag">슈퍼세트 ${run.length}종</p>` : ''}
    <button class="ex-head" data-ex-open="${w.id}" aria-expanded="${open}">
      <span class="ex-name">${esc(w.name)}</span>
      <span class="ex-count">${done ? `${done}/${setCount}` : setCount}세트</span>
      <span class="chev" aria-hidden="true">${open ? '▾' : '›'}</span>
    </button>${body}
  </div>${linkRow}`;
  }).join('');
}

// 세트 아래에 붙는 드롭 줄
// 본 세트 번호 (워밍업은 빼고 센다: W, W, 1, 2, 3)
function setNo(w, i) {
  return w.sets.slice(0, i + 1).filter((s) => !s.warmup).length;
}
function dropRowsHtml(w, i, s) {
  return dropsOf(s).map((d, k) => `<div class="set-row drop ${s.done ? 'done' : ''}">
    <span class="drop-mark" aria-hidden="true">↘</span>
    <input type="number" inputmode="decimal" min="0" step="0.5" value="${d.weight ?? ''}" placeholder="맨몸" data-drop-edit="${w.id}:${i}:${k}:weight" aria-label="${i + 1}세트 ${k + 1}번째 드롭 중량">
    <input type="number" inputmode="numeric" min="0" value="${d.reps ?? ''}" data-drop-edit="${w.id}:${i}:${k}:reps" aria-label="${i + 1}세트 ${k + 1}번째 드롭 횟수">
    <button class="del" data-drop-del="${w.id}:${i}:${k}" aria-label="드롭 삭제">✕</button>
  </div>`).join('');
}

function renderBurn(workouts, weight, burn) {
  $('#burnTotal').innerHTML = `${burn} <small>kcal</small>`;
  $('#burnList').innerHTML = workouts.length
    ? workouts.map((w) => `<div class="item">
        <div>${esc(w.name)} <span class="muted">${minutesOf(w)}분 · MET ${metOf(w.name)}${customMet(w.name) ? '(직접)' : ''}${isEstimated(w) ? ' · 시간 추정' : ''}</span></div>
        <strong>${burnOf(w, weight)} kcal</strong>
      </div>`).join('')
    : '<p class="muted">운동을 추가하면 소모 칼로리가 자동으로 계산돼요.</p>';

  [['#weightStep', 'weightStep'], ['#restSec', 'restSec']].forEach(([sel, key]) => {
    const el = $(sel);
    if (document.activeElement !== el) el.value = state.profile[key];
  });
  // 그 날 적은 체중이 없으면 마지막으로 적은 체중을 그대로 보여 준다("안 적으면 ○kg으로 계산해요" 안내 대신 — 사용자).
  // 계산도 그 값으로 한다(bodyWeight). 한 번도 안 적었으면 빈칸.
  const wEl = $('#bodyWeight');
  if (document.activeElement !== wEl) {
    const own = Number(state.days[currentDate]?.weight);
    const ever = weightEntries().length > 0 || Number(state.profile.weight) !== DEFAULT_WEIGHT;
    wEl.value = own > 0 ? own : (ever ? bodyWeight() : '');
  }
}

// 최근 7일 섭취·소모. 같은 단위(kcal)라 축 하나에 두 계열을 나란히 둔다.
function weekData(days = range) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = shiftDate(currentDate, -i);
    const d = state.days[date];
    out.push({ date, intake: d ? dayIntake(d) : 0, burn: dayBurn(date), weight: Number(d?.weight) || null });
  }
  return out;
}

// 막대 위쪽만 둥근 path (아래는 기준선에 붙어 있어야 한다)
function barPath(x, y, w, h, r = 4) {
  const rr = Math.min(r, w / 2, h);
  return `M${x} ${y + h}V${y + rr}a${rr} ${rr} 0 0 1 ${rr} ${-rr}h${w - rr * 2}a${rr} ${rr} 0 0 1 ${rr} ${rr}V${y + h}Z`;
}

// 값이 있는 점만 잇는 꺾은선. 계열이 하나뿐이라 제목이 곧 범례 역할을 한다.
function lineChart(points, { unit, cls, fmt }) {
  if (points.length < 1) return '';
  const W = 340, H = 150, L = 38, R = 8, T = 12, B = 22;
  const plotW = W - L - R, plotH = H - T - B;
  const vals = points.map((p) => p.value);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi === lo) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.15;
  lo -= pad; hi += pad;
  // 눈금은 읽을 수 있는 수로. 안 다듬으면 여백 15% 때문에 "94.95" 같은 값이 축에 박힌다.
  const tick = fmt ?? ((v) => (hi - lo >= 10 ? Math.round(v) : Math.round(v * 10) / 10));
  const x = (i) => points.length === 1 ? L + plotW / 2 : L + (i / (points.length - 1)) * plotW;
  const y = (v) => T + plotH - ((v - lo) / (hi - lo)) * plotH;

  const grid = [0, 0.5, 1].map((f) => {
    const gy = T + plotH - f * plotH;
    return `<line x1="${L}" y1="${gy}" x2="${W - R}" y2="${gy}" class="grid"/>
            <text x="${L - 6}" y="${gy + 4}" class="axis" text-anchor="end">${tick(lo + (hi - lo) * f)}</text>`;
  }).join('');

  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const dots = points.map((p, i) => `<g>
      <title>${fmtDate(p.date)} · ${p.value}${unit}</title>
      <circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="4.5" class="${cls}-dot"/>
    </g>`).join('');

  // 양 끝만 직접 라벨 (점마다 숫자를 적지 않는다)
  const ends = [0, points.length - 1].filter((i, k, a) => a.indexOf(i) === k).map((i) => {
    const p = points[i];
    const anchor = i === 0 && points.length > 1 ? 'start' : points.length === 1 ? 'middle' : 'end';
    return `<text x="${x(i).toFixed(1)}" y="${(y(p.value) - 10).toFixed(1)}" class="axis" text-anchor="${anchor}">${p.value}${unit}</text>`;
  }).join('');

  const xLabels = [0, points.length - 1].filter((i, k, a) => a.indexOf(i) === k)
    .map((i) => `<text x="${x(i).toFixed(1)}" y="${H - 6}" class="axis" text-anchor="${i === 0 && points.length > 1 ? 'start' : points.length === 1 ? 'middle' : 'end'}">${fmtDate(points[i].date)}</text>`).join('');

  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img">
    ${grid}<path d="${path}" class="${cls}-line"/>${dots}${ends}${xLabels}</svg>`;
}

let bodyMetric = 'weight';   // 몸 변화 창에서 그래프로 보는 지표
function renderWeightChart() {
  const m = BODY_METRICS.find((x) => x.key === bodyMetric) || BODY_METRICS[0];
  document.querySelectorAll('[data-body-metric]').forEach((b) => b.classList.toggle('on', b.dataset.bodyMetric === m.key));
  const all = bodyEntries(m.key);
  const from = shiftDate(currentDate, -(range - 1));
  const points = all.filter((e) => e.date >= from && e.date <= currentDate);
  if (points.length < 2) {
    $('#weightChart').innerHTML = `<p class="muted">${!all.length ? `아직 적은 ${m.label} 기록이 없어요.`
      : points.length ? '이 기간에 기록이 하나뿐이에요.' : `이 기간에 적은 ${m.label} 기록이 없어요.`}</p>`;
    return;
  }
  const diff = Math.round((points[points.length - 1].value - points[0].value) * 10) / 10;
  $('#weightChart').innerHTML =
    `<p class="muted">${points.length}번 기록 · ${diff > 0 ? '+' : ''}${diff} ${m.unit}</p>` +
    lineChart(points, { unit: m.unit, cls: 'w', fmt: (v) => v.toFixed(1) });
}
// 몸 변화 창: 보고 있는 날의 칸 4개 + 그래프 + 눈바디
function renderBodyPanel() {
  renderBodyInputs();
  renderWeightChart();
  renderBodyPhotos();
}
function renderBodyInputs() {
  const box = $('#bodyInputs');
  if (box.contains(document.activeElement)) return;   // 치는 중에 다시 그리면 입력이 끊긴다
  const d = state.days[currentDate] || {};
  const when = currentDate === todayStr() ? '오늘' : fmtDate(currentDate);
  box.innerHTML = `<p class="body-when">${when}</p>` + BODY_METRICS.map((m) => {
    const prev = bodyEntries(m.key).filter((e) => e.date < currentDate).at(-1);   // 칸이 비었으면 지난 값을 흐리게
    return `<label class="body-field"><span>${m.label}</span>
      <span class="body-num"><input type="number" inputmode="decimal" min="0" step="${m.step}" data-body-key="${m.key}"
        value="${Number(d[m.key]) > 0 ? Number(d[m.key]) : ''}" placeholder="${prev ? prev.value : ''}" aria-label="${m.label} (${m.unit})"><em>${m.unit}</em></span></label>`;
  }).join('');
}
// 눈바디: 날짜별 사진(day.bodyPhotos = [{ id }], 사진은 photos.js의 IndexedDB). 전·후 둘을 나란히
let bodyCmp = [null, null];   // 고른 전·후 사진 id (없으면 처음·최근)
let bodyPhotoUrls = [];        // 식단 사진(fillPhotos)과 따로 정리한다 — 같이 쓰면 식단 사진 URL까지 지워진다
function bodyPhotoList() {
  return Object.keys(state.days).sort()
    .flatMap((date) => (Array.isArray(state.days[date].bodyPhotos) ? state.days[date].bodyPhotos : []).map((p) => ({ date, id: p.id })));
}
function renderBodyPhotos() {
  const box = $('#bodyPhotos');
  const list = bodyPhotoList();
  if (!list.length) { box.innerHTML = ''; return; }
  const find = (id, fb) => list.find((p) => p.id === id) || fb;
  const pair = [find(bodyCmp[0], list[0]), find(bodyCmp[1], list.at(-1))];
  const name = (p) => {
    const same = list.filter((x) => x.date === p.date);
    return `${fmtDate(p.date)}${same.length > 1 ? ` (${same.indexOf(p) + 1})` : ''}`;
  };
  const kg = (p) => (Number(state.days[p.date]?.weight) > 0 ? `${state.days[p.date].weight}kg` : '');
  box.innerHTML = `
    <div class="body-cmp">${pair.map((p, i) => `
      <figure>
        <img data-body-photo="${esc(p.id)}" alt="${i ? '후' : '전'} ${fmtDate(p.date)}">
        <figcaption>
          <select data-body-cmp="${i}" aria-label="${i ? '후' : '전'} 사진">${list.map((x) => `<option value="${esc(x.id)}"${x === p ? ' selected' : ''}>${name(x)}</option>`).join('')}</select>
          <span>${kg(p)}</span>
        </figcaption>
      </figure>`).join('')}
    </div>
    <div class="body-strip">${list.slice().reverse().map((p) => `
      <div class="body-thumb"><img data-body-photo="${esc(p.id)}" alt="${fmtDate(p.date)} 눈바디"><span>${name(p)}</span>
        <button class="del" data-body-del="${p.date}|${esc(p.id)}" aria-label="${fmtDate(p.date)} 사진 지우기">✕</button></div>`).join('')}
    </div>`;
  fillBodyPhotos();
}
async function fillBodyPhotos() {
  bodyPhotoUrls.forEach((u) => URL.revokeObjectURL(u));
  bodyPhotoUrls = [];
  const urls = new Map();
  for (const img of $('#bodyPhotos').querySelectorAll('img[data-body-photo]')) {
    const id = img.dataset.bodyPhoto;
    try {
      if (!urls.has(id)) {
        const url = await getPhotoUrl(id);
        if (url) bodyPhotoUrls.push(url);
        urls.set(id, url);
      }
      if (urls.get(id)) img.src = urls.get(id);
      else img.classList.add('missing');      // 다른 기기에서 넘어온 기록 (사진은 "사진까지 내보내기"로 옮긴다)
    } catch { img.classList.add('missing'); }
  }
}

// 그 운동을 한 날마다 그날의 최고 1RM.
// 그냥 최고 중량으로 그리면 "같은 무게로 횟수를 늘린 날"이 제자리처럼 보인다.
// ---------- 정체 감지 ----------
// 최근 세 번(그 날의 최고 1RM)이 그 전 최고를 못 넘었고, 그게 열흘 넘게 이어졌으면 정체로 본다.
// 한 주 안에 몰아서 한 세 번은 정체가 아니다(회복이 덜 됐을 뿐). 유산소·맨몸(1RM이 없다)은 보지 않는다.
const PLATEAU_RUNS = 3;
const PLATEAU_MIN_DAYS = 10;
function plateauTip(name, before = currentDate) {
  if (!name || isCardioName(name) || !isOwnLoad(name)) return null;   // 1RM이 없는 운동은 정체를 못 본다
  const hist = liftHistory(name).filter((p) => p.date < before);
  if (hist.length < PLATEAU_RUNS + 1) return null;
  const recent = hist.slice(-PLATEAU_RUNS);
  const best = Math.max(...hist.slice(0, -PLATEAU_RUNS).map((p) => p.value));
  if (Math.max(...recent.map((p) => p.value)) > best) return null;
  if (daysBetween(recent[0].date, recent.at(-1).date) < PLATEAU_MIN_DAYS) return null;
  return { best, runs: PLATEAU_RUNS, since: recent[0].date, date: recent.at(-1).date };
}
function plateauText(p) {
  return `${p.runs}번 연속 1RM이 제자리예요(최고 ${p.best}kg, ${fmtDate(p.since)}부터). 한 주는 가볍게(무게 −10%) 하거나 비슷한 다른 운동으로 바꿔 보세요.`;
}
// 무게·횟수를 올리라는 제안이 있으면 그게 먼저다(올릴 수 있으면 정체가 아니다). 없거나 "유지"일 때만 정체를 말한다.
function plateauFor(name, tip, before = currentDate) {
  return !tip || tip.kind === 'hold' ? plateauTip(name, before) : null;
}

function liftHistory(name) {
  if (!isOwnLoad(name)) return [];     // 어시스트는 1RM이 없다 (유산소와 같은 취급)
  const key = metKey(name);
  return Object.keys(state.days).sort().map((date) => {
    const w = state.days[date].workouts.find((x) => metKey(x.name) === key);
    if (!w) return null;
    const top = Math.max(0, ...countedSets(w).map((s) => oneRM(Number(s.weight) || 0, Number(s.reps) || 0)));
    return top > 0 ? { date, value: top } : null;
  }).filter(Boolean);
}

function renderLiftChart() {
  const all = [...new Set(Object.keys(state.days).sort().reverse()
    .flatMap((d) => state.days[d].workouts.map((w) => w.name)))];
  // 유산소·어시스트는 1RM이 없다 (어시스트에 적는 숫자는 덜어 준 무게다 — 운동 상세의 횟수 그래프로)
  const names = all.filter((n) => !isCardioName(n) && isOwnLoad(n));
  $('#liftPick').hidden = $('#liftDetail').hidden = !names.length;
  if (!names.length) { $('#liftChart').innerHTML = `<p class="muted">${all.length ? '1RM을 낼 근력 운동 기록이 없어요.' : '아직 운동 기록이 없어요.'}</p>`; return; }

  // 처음 열었을 땐 중량 기록이 가장 많은 운동을 보여준다 (빈 그래프로 시작하지 않게)
  if (!names.some((n) => metKey(n) === metKey(liftPick))) {
    liftPick = names.slice()
      .sort((a, b) => liftHistory(b).length - liftHistory(a).length)[0];
  }
  $('#liftPick').innerHTML = names.map((n) =>
    `<option value="${esc(n)}"${metKey(n) === metKey(liftPick) ? ' selected' : ''}>${esc(n)}</option>`).join('');

  const from = shiftDate(currentDate, -(range - 1));
  const points = liftHistory(liftPick).filter((p) => p.date >= from && p.date <= currentDate);
  if (points.length < 2) {
    $('#liftChart').innerHTML = `<p class="muted">${points.length ? '이 기간에 기록이 하나뿐이에요.' : '이 기간에 중량 기록이 없어요.'} (맨몸 운동은 중량이 없어 그려지지 않아요)</p>`;
    return;
  }
  const diff = Math.round((points[points.length - 1].value - points[0].value) * 10) / 10;
  $('#liftChart').innerHTML =
    `<p class="muted">${points.length}회 · ${diff > 0 ? '+' : ''}${diff} kg</p>` +
    lineChart(points, { unit: 'kg', cls: 'l' });
}

// ---------- 운동 상세 ----------
// 한 운동의 모든 기록을 최근 날짜부터. 같은 날 같은 운동을 두 번 적었으면 둘 다 남긴다.
function exerciseLog(name) {
  const key = metKey(name);
  const out = [];
  for (const date of Object.keys(state.days).sort().reverse()) {
    for (const w of state.days[date].workouts) {
      if (metKey(w.name) === key) out.push({ date, w });
    }
  }
  return out;
}

const SHEET_ROWS = 30;   // 기록이 쌓여도 한 번에 다 그리면 무겁다

// ---------- 전체 화면 창 (운동 상세·검토 화면 등) ----------
// 휴대폰 뒤로가기로 닫히게, 열 때마다 history에 한 칸씩 넣는다(안 넣으면 뒤로가기에 앱이 꺼진다).
// 창이 겹칠 수 있어서(1RM 그래프 위에 운동 상세) 뒤로가기는 맨 위 창부터 닫는다.
const layers = [];        // 열린 순서대로 'ex', 'scan' …
let pushed = 0;           // history에 넣은 칸 수
let ownBacks = 0;         // ✕로 닫으며 우리가 부른 history.back() — 이때 오는 popstate는 무시한다
function layerOpened(name) {
  if (layers.includes(name)) return;
  layers.push(name);
  try { history.pushState({ layer: name }, ''); pushed += 1; } catch { /* file:// 등에서 막히면 버튼으로만 닫는다 */ }
  document.body.classList.add('sheet-open');
}
function layerClosed(name, fromPop) {
  const at = layers.indexOf(name);
  if (at < 0) return;
  layers.splice(at, 1);
  if (!layers.length) document.body.classList.remove('sheet-open');
  if (fromPop) { pushed = Math.max(0, pushed - 1); return; }
  // ✕·ESC로 닫았으면 넣어 둔 칸을 도로 뺀다. 안 빼면 닫은 뒤 뒤로가기가 한 번 먹통이 된다.
  if (pushed > 0) { pushed -= 1; ownBacks += 1; history.back(); }
}
window.addEventListener('popstate', () => {
  if (ownBacks > 0) { ownBacks -= 1; return; }
  const top = layers.at(-1);
  if (top === 'help') closeHelp(true);
  else if (top === 'menu') closeMenu(true);
  else if (top === 'timer') closeTimer(true);
  else if (top === 'weight' || top === 'lift') closeChartSheet(top, true);
  else if (top === 'data') closeData(true);
  else if (top === 'share') closeShare(true);
  else if (top === 'onboard') closeOnboard(true);
  else if (top === 'pick') closePicker(true);
  else if (top === 'plate') closePlates(true);
  else if (top === 'scan') closeScan(true);
  else if (top === 'move') closeMove(true);
  else if (top === 'ex') closeExSheet(true);
});

function openExSheet(name) {
  if (!String(name ?? '').trim()) return;
  exSheetName = name;
  layerOpened('ex');
  renderExSheet();
  // 새 운동을 열면 맨 위부터. 시트 요소를 그대로 두고 속만 갈아끼워서, 안 되돌리면 앞 운동을 보던 위치에서 열린다.
  $('#exSheetBody').scrollTop = 0;
}

function closeExSheet(fromPop = false) {
  if (!exSheetName) return;
  exSheetName = null;
  $('#exSheet').hidden = true;
  layerClosed('ex', fromPop);
}

// ---------- 사진에서 찾은 음식 검토하기 ----------
// 식판·상차림 사진 한 장에 음식이 여럿이면, 바로 넣지 않고 여기서 고쳐 한 번에 넣는다.
// 넣기 전에는 기록을 건드리지 않는다. 날짜는 **열 때의 날짜**를 쓴다(스와이프로 날짜가 바뀌는 앱이다).
let scan = null;        // { photo, date, rows: [{ id, box: [x,y,w,h], name, amount, kcal, protein, cands, busy }] }
let scanOpen = null;    // 이름을 고르는 중인 줄 번호
let scanUrl = null;     // 검토 화면 사진 URL (fillPhotos는 부를 때마다 모든 URL을 지운다 — 따로 둔다)
// 검토 화면을 띄운 적 있는 사진. 검토를 그만두고 이름 하나만 적어 넣어도 **통째로 배우면 안 된다**
// (음식이 여럿인 사진을 한 음식으로 배우면 그 뒤 모든 인식의 예시가 오염된다).
const scannedPhotos = new Set();

async function startScan(photoId, boxes) {
  scan = {
    photo: photoId,
    date: currentDate,
    rows: boxes.map((b) => ({
      id: uid(), box: [b.x, b.y, b.w, b.h], name: '', amount: '', kcal: null, protein: null, cands: [], busy: true,
    })),
  };
  scanOpen = null;
  scannedPhotos.add(photoId);
  openScan();
  for (const row of scan.rows) await scanRecognize(row);
}

// 상자 하나를 잘라 이름을 정한다. 못 알아보면 이름 없는 줄로 남는다(사람이 적는다).
async function scanRecognize(row) {
  const photo = scan?.photo;
  try {
    const blob = await cropPhoto(photo, row.box);
    const res = await recognizeBlob(blob);
    if (!scan || scan.photo !== photo || !scan.rows.includes(row)) return;
    row.cands = res.cands;
    if (res.auto) {
      const m = mealFromPhoto(res.auto, photo);
      row.name = m.name; row.amount = m.amount; row.kcal = m.kcal; row.protein = m.protein;
    }
  } catch { /* 모델을 못 받거나 사진이 없으면 이름을 직접 적는다 */ }
  if (scan && scan.rows.includes(row)) { row.busy = false; renderScan(); }
}

function openScan() {
  $('#scanSheet').hidden = false;
  layerOpened('scan');
  renderScan();
  fillScanPhoto();
}
function closeScan(fromPop = false) {
  if ($('#scanSheet').hidden) return;
  $('#scanSheet').hidden = true;
  scan = null;
  scanOpen = null;
  releaseScanUrl();
  $('#scanImg').removeAttribute('src');
  layerClosed('scan', fromPop);
}
function releaseScanUrl() {
  if (scanUrl) URL.revokeObjectURL(scanUrl);
  scanUrl = null;
}

function scanRowHtml(r, i) {
  const name = r.name.trim();
  return `<div class="scan-row" data-scan-row="${i}">
    <span class="scan-no">${i + 1}</span>
    <button type="button" class="scan-name${name ? '' : ' unknown'}" data-scan-name="${i}">${r.busy ? '보는 중…' : (name ? esc(name) : '? 직접 적기')}</button>
    <button type="button" class="del" data-scan-del="${i}" aria-label="${i + 1}번 빼기">✕</button>
    <span class="scan-fields">
      <input class="scan-amount" data-scan-amount="${i}" value="${esc(r.amount)}" placeholder="양" aria-label="${i + 1}번 양">
      <input class="scan-kcal" type="number" inputmode="numeric" min="0" data-scan-kcal="${i}" value="${r.kcal ?? ''}" placeholder="kcal" aria-label="${i + 1}번 칼로리">
    </span>
    ${scanOpen === i ? `<div class="scan-edit">
      ${r.cands.length ? `<div class="chips">${r.cands.map((n, j) => `<button type="button" class="chip" data-scan-cand="${i}|${j}">${esc(n)}</button>`).join('')}</div>` : ''}
      <span class="row"><span class="food-name-wrap"><input class="scan-type" data-scan-type="${i}" value="${esc(name)}"
        placeholder="음식 이름" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="scanSuggest"
        aria-expanded="false" aria-label="${i + 1}번 이름"><div id="scanSuggest" class="suggest" role="listbox" aria-label="음식 후보" hidden></div></span><button type="button" data-scan-done="${i}">확인</button></span>
    </div>` : ''}
  </div>`;
}

function renderScan() {
  if (!scan) return;
  const named = scan.rows.filter((r) => r.name.trim()).length;
  if (!scanDrag) {              // 끄는 중엔 손가락이 잡고 있는 요소를 갈아치우지 않는다
    $('#scanMarks').innerHTML = scan.rows.map((r, i) =>
      `<span class="scan-mark${scanOpen === i ? ' on' : ''}" data-scan-mark="${i}" style="left:${r.box[0] * 100}%;top:${r.box[1] * 100}%;width:${r.box[2] * 100}%;height:${r.box[3] * 100}%"><b class="scan-no-badge" data-scan-no="${i}">${i + 1}</b>${SCAN_GRIPS}</span>`).join('');
  }
  const el = document.activeElement;
  if (!(el && el.tagName === 'INPUT' && $('#scanRows').contains(el))) {   // 치는 중이면 줄은 건드리지 않는다
    $('#scanRows').innerHTML = scan.rows.map(scanRowHtml).join('');
  }
  const add = $('#scanAdd');
  const busy = scan.rows.filter((r) => r.busy).length;
  add.disabled = !named;
  add.textContent = named ? `${named}가지 넣기` : (busy ? `알아보는 중 ${scan.rows.length - busy}/${scan.rows.length}` : '이름을 적어 주세요');
}

// 사진은 IndexedDB에 있어서 창을 열고 나서 채운다 (식단 목록 URL과 따로 — fillPhotos는 부를 때마다 전부 지운다)
async function fillScanPhoto() {
  const photo = scan?.photo;
  if (!photo) return;
  try {
    const url = await getPhotoUrl(photo);
    if (!url) return;
    if (scan?.photo !== photo) { URL.revokeObjectURL(url); return; }
    releaseScanUrl();
    scanUrl = url;
    $('#scanImg').src = url;
  } catch { /* 이 기기에 없는 사진 */ }
}

// 이름이 있는 줄만 기록에 넣는다. 되돌리기는 한 번으로 전부 되돌아간다.
function scanCommit() {
  if (!scan) return;
  const rows = scan.rows.filter((r) => r.name.trim());
  if (!rows.length) return;
  const photo = scan.photo, date = scan.date;
  pushUndo(`사진에서 ${rows.length}가지 넣었어요`);
  const d = day(date);
  const added = [];
  rows.forEach((r) => {
    const name = r.name.trim();
    const base = mealFromPhoto(name, photo);          // 늘 먹던 양 → 1인분, 칼로리는 표에서
    const amount = r.amount.trim() || base.amount;
    const est = estimateKcal(name, amount);
    const m = {
      ...base, id: r.id, amount, box: r.box,
      kcal: r.kcal ?? (est ? est.kcal : base.kcal),
      protein: r.protein ?? (est ? est.protein : base.protein),
    };
    d.meals.push(m);
    added.push(m);
  });
  save();
  if (pendingPhoto === photo) resetMealForm();
  closeScan();
  render();
  added.forEach((m) => { if (typeof learnCrop === 'function') learnCrop(photo, m.id, m.box); });
}

// 이름을 정하면 양·칼로리도 그 음식 기준으로 채운다
function scanSetName(i, name) {
  const r = scan?.rows[i];
  if (!r) return;
  // 이름을 정했으면 줄을 닫는다. renderScan은 **이름 칸에 포커스가 있으면 줄을 다시 그리지 않으므로**
  // (치는 중에 갈아치우지 않으려고) 먼저 포커스를 놓아 줘야 한다 — 안 하면 고른 뒤에도 줄이 열린 채였다.
  const inp = suggestEls('scan').input;
  if (document.activeElement === inp) inp.blur();
  hideFoodSuggest('scan');
  r.name = String(name).trim();
  if (r.name) {
    const m = mealFromPhoto(r.name, scan.photo);
    r.amount = r.amount.trim() || m.amount;
    const est = estimateKcal(r.name, r.amount);
    r.kcal = est ? est.kcal : m.kcal;
    r.protein = est ? est.protein : m.protein;
  }
  scanOpen = null;
  renderScan();
}

// 검출기가 놓친 반찬은 사진을 톡 쳐서 더한다 (C안). 기본 상자는 짧은 변의 35%,
// 이미 있는 상자와 겹치면 안 겹칠 때까지 줄인다(최소 15%). 사진 밖으로 나가면 안으로 민다.
const SCAN_TAP = 0.35, SCAN_TAP_MIN = 0.15, SCAN_MIN_BOX = 0.05;
// 네 모서리 손잡이 (상자를 키우고 줄인다)
const SCAN_GRIPS = ['nw', 'ne', 'sw', 'se'].map((h) => `<i class="scan-h scan-h-${h}" data-scan-h="${h}"></i>`).join('');

function scanClampBox(b) {
  let [x, y, w, h] = b;
  w = Math.min(1, Math.max(SCAN_MIN_BOX, w));
  h = Math.min(1, Math.max(SCAN_MIN_BOX, h));
  x = Math.min(1 - w, Math.max(0, x));
  y = Math.min(1 - h, Math.max(0, y));
  return [x, y, w, h];
}
function scanOverlap(a, b) {
  return !(a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1]);
}

async function scanTap(nx, ny) {
  if (!scan) return;
  const img = $('#scanImg');
  const iw = img?.naturalWidth || 0, ih = img?.naturalHeight || 0;
  const short = iw && ih ? Math.min(iw, ih) : 0;
  let box = null;
  for (let f = SCAN_TAP; f >= SCAN_TAP_MIN - 1e-6; f -= 0.05) {
    const w = short ? (short * f) / iw : f, h = short ? (short * f) / ih : f;
    box = scanClampBox([nx - w / 2, ny - h / 2, w, h]);
    if (!scan.rows.some((r) => scanOverlap(r.box, box))) break;
  }
  const row = { id: uid(), box, name: '', amount: '', kcal: null, protein: null, cands: [], busy: true };
  scan.rows.push(row);
  renderScan();
  await scanRecognize(row);
}

$('#scanImg').addEventListener('click', (e) => {
  if (!scan || scanDrag || Date.now() - scanDragEnd < 300) return;   // 끌고 놓은 직후의 click은 상자 더하기가 아니다
  const r = e.currentTarget.getBoundingClientRect();
  if (!r.width || !r.height) return;
  scanTap((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
});

// 상자 고치기: 네 모서리 손잡이로 키우고 줄이고, 가운데를 끌면 옮긴다.
// 끄는 동안은 #scanMarks를 다시 그리지 않는다 (다시 그리면 손가락을 잡아 둔 요소가 사라진다).
let scanDrag = null;   // { i, mode, sx, sy, box, rect, moved }
let scanDragEnd = 0;
$('#scanMarks').addEventListener('pointerdown', (e) => {
  const mark = e.target.closest('[data-scan-mark]');
  if (!mark || !scan) return;
  const rect = $('#scanImg').getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const i = Number(mark.dataset.scanMark);
  if (!scan.rows[i]) return;
  scanDrag = { i, mode: e.target.closest('[data-scan-h]')?.dataset.scanH ?? 'move', sx: e.clientX, sy: e.clientY, box: scan.rows[i].box.slice(), rect, moved: false };
  mark.setPointerCapture?.(e.pointerId);
  e.preventDefault();
});
$('#scanMarks').addEventListener('pointermove', (e) => {
  const d = scanDrag;
  if (!d || !scan?.rows[d.i]) return;
  const dx = (e.clientX - d.sx) / d.rect.width, dy = (e.clientY - d.sy) / d.rect.height;
  if (Math.abs(dx) > 0.004 || Math.abs(dy) > 0.004) d.moved = true;
  let box;
  if (d.mode === 'move') {
    box = scanClampBox([d.box[0] + dx, d.box[1] + dy, d.box[2], d.box[3]]);
  } else {
    // 모서리를 끌면 반대쪽 모서리는 그 자리에 있어야 한다 (끌린 모서리만 움직인다)
    const left = d.mode === 'nw' || d.mode === 'sw';
    const top = d.mode === 'nw' || d.mode === 'ne';
    const fx = left ? d.box[0] + d.box[2] : d.box[0];
    const fy = top ? d.box[1] + d.box[3] : d.box[1];
    const mx = Math.min(1, Math.max(0, (left ? d.box[0] : d.box[0] + d.box[2]) + dx));
    const my = Math.min(1, Math.max(0, (top ? d.box[1] : d.box[1] + d.box[3]) + dy));
    let [x, y, w, h] = [Math.min(fx, mx), Math.min(fy, my), Math.abs(fx - mx), Math.abs(fy - my)];
    if (w < SCAN_MIN_BOX) { w = SCAN_MIN_BOX; x = Math.min(x, 1 - w); }
    if (h < SCAN_MIN_BOX) { h = SCAN_MIN_BOX; y = Math.min(y, 1 - h); }
    box = [x, y, w, h];
  }
  scan.rows[d.i].box = box;
  const mark = $(`[data-scan-mark="${d.i}"]`);
  if (mark) {
    mark.style.left = `${box[0] * 100}%`; mark.style.top = `${box[1] * 100}%`;
    mark.style.width = `${box[2] * 100}%`; mark.style.height = `${box[3] * 100}%`;
  }
});
$('#scanMarks').addEventListener('pointerup', () => {
  const d = scanDrag;
  scanDrag = null;
  scanDragEnd = Date.now();
  if (!d || !scan?.rows[d.i]) return;
  if (!d.moved) {                    // 끌지 않고 번호만 눌렀으면 그 줄을 연다
    if (d.mode === 'move') { scanOpen = scanOpen === d.i ? null : d.i; renderScan(); }
    return;
  }
  const row = scan.rows[d.i];        // 상자가 달라졌으니 그 자리를 다시 알아본다
  row.busy = true;
  renderScan();
  scanRecognize(row);
});
$('#scanMarks').addEventListener('pointercancel', () => { scanDrag = null; scanDragEnd = Date.now(); });

$('#scanClose').addEventListener('click', () => closeScan());
$('#scanBody').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || !scan) return;
  const ds = t.dataset;
  if (ds.foodPick != null) return pickFood(Number(ds.foodPick));
  if (t.id === 'scanAdd') return scanCommit();
  if (ds.scanDel != null) {
    scan.rows.splice(Number(ds.scanDel), 1);
    scanOpen = null;
    if (!scan.rows.length) return closeScan();
    return renderScan();
  }
  if (ds.scanName != null) {
    scanOpen = scanOpen === Number(ds.scanName) ? null : Number(ds.scanName);
    return renderScan();
  }
  if (ds.scanCand) {
    const [i, j] = ds.scanCand.split('|').map(Number);
    return scanSetName(i, scan.rows[i]?.cands[j] ?? '');
  }
  if (ds.scanDone != null) {
    const i = Number(ds.scanDone);
    return scanSetName(i, $(`[data-scan-type="${i}"]`)?.value ?? '');
  }
});
// 이름 칸: 치면 후보, 고르면 scanSetName. 누르는 동안 포커스가 빠지면 목록이 먼저 닫힌다(식단 폼과 같은 이유).
$('#scanRows').addEventListener('focusin', (e) => {
  if (e.target.classList.contains('scan-type')) renderFoodSuggest('scan');
});
$('#scanRows').addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('scan-type')) return;
  if (suggestKeydown(e, 'scan')) return;
  if (e.key === 'Enter') {                 // 다 쳤으면 Enter로 확인 (확인 버튼과 같게)
    e.preventDefault();
    scanSetName(Number(e.target.dataset.scanType), e.target.value);
  }
});
['pointerdown', 'mousedown'].forEach((ev) => $('#scanBody').addEventListener(ev, (e) => {
  if (e.target.closest('#scanSuggest')) e.preventDefault();
}));
$('#scanBody').addEventListener('input', (e) => {
  const ds = e.target.dataset;
  if (ds.scanType != null) { foodSuggestActive = -1; return renderFoodSuggest('scan'); }
  const at = Number(ds.scanAmount ?? ds.scanKcal ?? -1);
  const r = scan?.rows[at];
  if (!r) return;
  if (ds.scanAmount != null) {
    r.amount = e.target.value;
    const est = r.kcalTouched ? null : (r.name.trim() ? estimateKcal(r.name.trim(), r.amount) : null);
    if (est) {                       // 직접 고친 칼로리는 자동값이 덮지 않는다 (앱 전체 규칙)
      r.kcal = est.kcal; r.protein = est.protein;
      const box = $(`[data-scan-kcal="${at}"]`);
      if (box) box.value = est.kcal ?? '';
    }
  } else if (ds.scanKcal != null) {
    r.kcal = e.target.value === '' ? null : nonNeg(e.target.value);
    r.kcalTouched = e.target.value !== '';     // 비우면 다시 자동으로
  }
});

// ---------- 다른 날로 옮기기 ----------
// 사용자: "다른 날짜로 옮기는 기능을 만들어야 한다". 앱을 열어 둔 채 날이 바뀌어 오늘 운동이 어제로 들어간 일이 있었다.
// 운동 카드 하나(슈퍼세트면 묶음째), 식단 하나, 달력의 하루치 운동을 옮긴다.
// 옮긴 항목은 **새 id**로 넣고 원래 날엔 지운 id를 남긴다(markDeleted). 같은 id를 쓰면 다시 원래 날로
// 옮겼을 때 그 날의 지운 목록에 걸려 다른 기기와 합칠 때 사라진다.
let moving = null;   // { from, workouts: [id], meals: [id], whole, what }
function openMove(m) {
  if (!m.workouts.length && !m.meals.length) return;
  moving = m;
  $('#moveSheet').hidden = false;
  layerOpened('move');
  renderMove();
}
function closeMove(fromPop = false) {
  if ($('#moveSheet').hidden) return;
  $('#moveSheet').hidden = true;
  moving = null;
  layerClosed('move', fromPop);
}
function renderMove() {
  const m = moving;
  const today = todayStr();
  const quick = [today, shiftDate(today, -1), shiftDate(today, -2), shiftDate(today, 1)].filter((d) => d !== m.from).slice(0, 3);
  $('#moveBody').innerHTML = `
    <p class="move-what"><b>${esc(m.what)}</b><br><span class="muted">${dateLabel(m.from)}에서</span></p>
    <div class="move-quick">${quick.map((d) => `<button type="button" class="move-chip" data-move-to="${d}">${dateLabel(d)}로</button>`).join('')}</div>
    <label class="move-pick">다른 날
      <span class="row"><input type="date" id="moveDate" value="${m.from}"><button type="button" data-move-to="pick">이 날로 옮기기</button></span>
    </label>`;
}
function moveItems(to) {
  const m = moving;
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to === m.from) return false;
  pushUndo(`${m.what}을(를) ${fmtDate(to)}로 옮겼어요`);
  const src = day(m.from), dst = day(to);
  const ss = ssRemap();                       // 옮겨 간 날의 슈퍼세트 표시와 안 섞이게
  for (const w of src.workouts.filter((x) => m.workouts.includes(x.id))) {
    const copy = structuredClone(w);
    copy.id = uid();
    if (w.ss) copy.ss = ss(w.ss);
    dst.workouts.push(copy);
    markDeleted(w.id, m.from);
  }
  for (const x of src.meals.filter((y) => m.meals.includes(y.id))) {
    dst.meals.push({ ...structuredClone(x), id: uid() });   // 사진은 id로 이어져 있어서 그대로 따라간다
    markDeleted(x.id, m.from);
  }
  src.workouts = src.workouts.filter((x) => !m.workouts.includes(x.id));
  src.meals = src.meals.filter((x) => !m.meals.includes(x.id));
  ssNormalize(src.workouts);
  ssNormalize(dst.workouts);
  if (m.whole) {
    // 하루치를 옮기면 그 날의 분할 이름과 운동 시간도 같이
    if (src.split && !dst.split) dst.split = src.split;
    delete src.split;
    if (Number(src.sessionMin) > 0) { dst.sessionMin = (Number(dst.sessionMin) || 0) + Number(src.sessionMin); delete src.sessionMin; }
  }
  closeMove();
  save();
  render();
  return true;
}

// ---------- 원판 계산기 ----------
// 바벨 무게를 보면 한쪽에 무슨 원판을 끼울지 바로 알려 준다(카드의 다음 세트 아래 한 줄).
// 누르면 계산기 창: 무게를 바꿔 보고, 바 무게·있는 원판을 정한다(헬스장마다 달라서 profile.plates).
const PLATE_SIZES = [25, 20, 15, 10, 5, 2.5, 1.25, 0.5];
const DEFAULT_PLATES = { bar: 20, sizes: [20, 15, 10, 5, 2.5, 1.25] };   // 25kg은 없는 헬스장이 많아 기본은 끔
const BAR_CHOICES = [20, 15, 10, 7.5];
let plateKg = 60;
function plateCfg() {
  const p = state.profile.plates;
  const bar = Number(p?.bar);
  const sizes = Array.isArray(p?.sizes) ? PLATE_SIZES.filter((x) => p.sizes.map(Number).includes(x)) : [];
  return { bar: bar >= 0 && bar <= 50 ? bar : DEFAULT_PLATES.bar, sizes: sizes.length ? sizes : [...DEFAULT_PLATES.sizes] };
}
function isBarbell(name) {
  const k = metKey(name);
  return BARBELL.has(k) || k.includes('바벨');
}
// 한쪽에 끼울 원판(큰 것부터). 있는 원판으로 딱 못 맞추면 그보다 가벼운 가장 가까운 무게(actual)
function platesFor(total, cfg = plateCfg()) {
  const t = Number(total) || 0;
  if (t < cfg.bar) return { under: true, plates: [], actual: t };
  let side = Math.round((t - cfg.bar) / 2 * 1000) / 1000;
  const plates = [];
  for (const p of cfg.sizes) {
    while (side >= p - 1e-9) { plates.push(p); side = Math.round((side - p) * 1000) / 1000; }
  }
  return { under: false, plates, actual: cfg.bar + 2 * plates.reduce((a, b) => a + b, 0) };
}
function plateText(total) {
  const r = platesFor(total);
  if (r.under) return `바(${plateCfg().bar}kg)보다 가벼워요`;
  if (!r.plates.length) return '빈 바';
  return `한쪽 ${r.plates.join(' · ')}${r.actual !== Number(total) ? ` (= ${r.actual}kg)` : ''}`;
}
// 카드: 아직 안 한 다음 세트 무게의 원판 한 줄 (바벨 운동만)
function plateLineHtml(w) {
  if (!isBarbell(w.name)) return '';
  const kg = Number(w.sets.find((s) => !s.done)?.weight) || 0;
  return kg > 0 ? `<button class="plate-line" data-plates="${kg}">${ic('plate')}${kg}kg · ${plateText(kg)}</button>` : '';
}
function openPlates(kg) {
  if (Number(kg) > 0) plateKg = Number(kg);
  $('#plateSheet').hidden = false;
  layerOpened('plate');
  renderPlates();
}
function closePlates(fromPop = false) {
  if ($('#plateSheet').hidden) return;
  $('#plateSheet').hidden = true;
  layerClosed('plate', fromPop);
}
function plateResultHtml() {
  const cfg = plateCfg();
  const r = platesFor(plateKg, cfg);
  if (r.under) return `<p class="plate-msg">바(${cfg.bar}kg)보다 가벼워요.</p>`;
  const max = Math.max(...PLATE_SIZES);
  // 한쪽 그림: 바 끝 → 큰 원판부터 바깥으로. 높이가 원판 크기
  const viz = `<div class="plate-viz" aria-hidden="true"><span class="plate-bar"></span>${r.plates.map((p) =>
    `<span class="plate" style="height:${Math.round(34 + 66 * Math.sqrt(p / max))}%">${p}</span>`).join('')}<span class="plate-end"></span></div>`;
  return `${viz}
    <p class="plate-msg"><b>${r.plates.length ? `한쪽 ${r.plates.join(' · ')}` : '빈 바'}</b>
      <span class="muted">바 ${cfg.bar}kg${r.plates.length ? ` + 양쪽 ${r.plates.reduce((a, b) => a + b, 0)}kg씩` : ''}</span></p>
    ${r.actual !== plateKg ? `<p class="plate-msg muted">있는 원판으론 ${plateKg}kg을 딱 못 맞춰요. 이렇게 끼우면 ${r.actual}kg이에요.</p>` : ''}`;
}
function renderPlates() {
  const cfg = plateCfg();
  $('#plateBody').innerHTML = `
    <div class="plate-kg">
      <button type="button" data-plate-step="-1" aria-label="무게 줄이기">−</button>
      <label><input id="plateKg" type="number" inputmode="decimal" min="0" step="0.5" value="${plateKg}" aria-label="바벨 전체 무게"><span>kg</span></label>
      <button type="button" data-plate-step="1" aria-label="무게 늘리기">+</button>
    </div>
    <div id="plateResult">${plateResultHtml()}</div>
    <h4>바 무게</h4>
    <div class="part-pick">${BAR_CHOICES.map((b) => `<button type="button" class="part-chip ${b === cfg.bar ? 'on' : ''}" data-plate-bar="${b}">${b}kg</button>`).join('')}</div>
    <h4>헬스장에 있는 원판</h4>
    <div class="part-pick">${PLATE_SIZES.map((p) => `<button type="button" class="part-chip ${cfg.sizes.includes(p) ? 'on' : ''}" data-plate-size="${p}" aria-pressed="${cfg.sizes.includes(p)}">${p}</button>`).join('')}</div>`;
}
function setPlateCfg(change) {
  const cfg = { ...plateCfg(), ...change };
  state.profile.plates = { bar: cfg.bar, sizes: cfg.sizes };
  save();
  renderPlates();
  render();                       // 카드의 원판 줄도 바뀐다
}

// 워밍업 자동: 첫 본 세트 무게를 보고 가벼운 것부터 몇 세트를 한 번에 짠다.
// 바벨이면 빈 바×10 → 40%×5 → 60%×3 → 80%×2, 아니면 50%×10 → 75%×5 (흔히 쓰는 짜임).
// 무게는 ± 단위로 맞추고, 바보다 가볍거나 앞 세트와 같아지는 단계는 건너뛴다.
function warmupRamp(name, work) {
  const W = Number(work) || 0;
  // 보조 기구는 핀이 클수록 가볍다 — 비율을 핀 무게로 뒤집고(scaleLoad), 핀 0(맨몸)에서도 짤 수 있다.
  const assist = isAssistLoad(name);
  if (!(W > 0) && !assist) return [];
  const step = Number(state.profile.weightStep) || 2.5;
  const round = (x) => Math.round(Math.round(x / step) * step * 100) / 100;
  const bar = isBarbell(name) ? plateCfg().bar : 0;
  const plan = bar ? [[null, 10], [0.4, 5], [0.6, 3], [0.8, 2]] : [[0.5, 10], [0.75, 5]];
  const out = [];
  for (const [f, reps] of plan) {
    const kg = f === null ? bar : (assist ? scaleLoad(name, W, f) : round(W * f));
    const prev = out.at(-1)?.weight;
    // 본 세트보다 가벼워야 하고 단계마다 무거워져야 한다 (보조는 핀이 줄어드는 쪽이 무거워지는 쪽)
    if (assist ? (kg <= W || (prev !== undefined && kg >= prev))
      : (kg <= 0 || kg >= W || kg < bar || kg <= (prev ?? 0))) continue;
    out.push({ weight: kg, reps, warmup: true });
  }
  return out;
}

// ---------- 운동 고르기 ----------
// 운동이 200가지가 넘어서 자동완성만으론 뭐가 있는지 모른다(사용자: "운동 종류가 워낙 많다").
// 운동 폼 이름 칸 옆 "📋 목록"으로 열고, 부위별로 훑거나 이름(다른 이름 포함)으로 찾아 누르면 칸에 들어간다.
const PICK_TABS = ['최근', '가슴', '등', '하체', '어깨', '이두', '삼두', '코어', '유산소', '전신'];
let pickTarget = null;    // 'main'(운동 폼) 또는 슈퍼세트 칸 번호
let pickTab = null;       // 보고 있는 탭. 다시 열면 그대로
// 내가 한 운동: 같은 운동(metKey)끼리 묶어 가장 최근에 적은 이름으로, 최근 순
function myExercises() {
  const seen = new Map();
  for (const date of Object.keys(state.days).sort().reverse()) {
    for (const w of state.days[date].workouts) {
      const key = metKey(w.name);
      if (key && !seen.has(key)) seen.set(key, { key, name: String(w.name).trim(), date, w });
    }
  }
  return [...seen.values()];
}
// 검색어가 이름·정식 이름·다른 이름 중 어디에 걸리는지. 다른 이름으로 걸리면 그 이름을 돌려준다(화면에 보여 주려고)
function pickMatch(name, q) {
  if (exKey(name).includes(q) || metKey(name).includes(q)) return { hit: true, alias: null };
  const alias = EX_INFO.get(metKey(name))?.aliases.find((a) => exKey(a).includes(q));
  return alias ? { hit: true, alias } : { hit: false };
}
function openPicker(target) {
  pickTarget = target;
  if (target === 'main' && partPick) pickTab = partPick;          // 부위를 먼저 눌렀으면 그 부위부터
  pickTab ??= myExercises().length ? '최근' : '가슴';
  $('#pickSearch').value = '';
  $('#pickSheet').hidden = false;
  layerOpened('pick');
  renderPicker();
  $('#pickList').scrollTop = 0;
}
function closePicker(fromPop = false) {
  if ($('#pickSheet').hidden) return;
  $('#pickSheet').hidden = true;
  pickTarget = null;
  layerClosed('pick', fromPop);
}
function pickRowHtml({ name, mine, alias }, showPart) {
  const sub = alias ? `"${esc(alias)}"` : (mine ? `${fmtDate(mine.date)} · ${esc(setsText(mine.w))}` : '');
  return `<button type="button" class="pick-row" data-pick-name="${esc(name)}">
    <b>${esc(name)}</b>${showPart ? `<em>${partOf(name)}</em>` : ''}
    ${sub ? `<span>${sub}</span>` : ''}
  </button>`;
}
function renderPicker() {
  const raw = $('#pickSearch').value.trim();
  const q = exKey(raw);
  $('#pickTabs').innerHTML = PICK_TABS.map((p) =>
    `<button type="button" class="part-chip ${!q && p === pickTab ? 'on' : ''}" data-pick-tab="${p}">${p}</button>`).join('');
  const mine = myExercises();
  const mineKeys = new Set(mine.map((m) => m.key));
  let html;
  if (q) {
    // 찾기: 내가 한 운동 먼저, 그다음 목록 순서. 부위가 섞이니 부위를 같이 적는다
    const rows = [];
    for (const m of mine) { const r = pickMatch(m.name, q); if (r.hit) rows.push({ name: m.name, mine: m, alias: r.alias }); }
    for (const [name] of EXERCISES) {
      if (mineKeys.has(metKey(name))) continue;
      const r = pickMatch(name, q);
      if (r.hit) rows.push({ name, alias: r.alias });
    }
    const exact = rows.some((r) => metKey(r.name) === metKey(raw));
    html = rows.map((r) => pickRowHtml(r, true)).join('')
      + (exact ? '' : `<button type="button" class="pick-row pick-own" data-pick-name="${esc(raw)}"><b>"${esc(raw)}" 그대로 쓰기</b>
          <span>${rows.length ? '목록에 없는 이름으로 적어요' : '목록에 없어요. 이 이름으로 적어요'}</span></button>`);
  } else if (pickTab === '최근') {
    html = mine.length ? mine.slice(0, 60).map((m) => pickRowHtml({ name: m.name, mine: m }, true)).join('')
      : '<p class="cal-empty">아직 한 운동이 없어요. 위에서 부위를 골라 보세요.</p>';
  } else {
    // 부위: 내가 한 운동 먼저(직접 고른 부위도 따른다), 그다음 목록에서 안 해 본 운동
    const done = mine.filter((m) => partOf(m.name) === pickTab);
    const rest = EXERCISES.filter(([name]) => partOf(name) === pickTab && !mineKeys.has(metKey(name)));
    html = (done.length ? `<h4 class="pick-sec">내가 한 운동</h4>${done.map((m) => pickRowHtml({ name: m.name, mine: m })).join('')}` : '')
      + (rest.length ? `${done.length ? '<h4 class="pick-sec">다른 운동</h4>' : ''}${rest.map(([name]) => pickRowHtml({ name })).join('')}` : '');
  }
  $('#pickList').innerHTML = html;
}
function pickExercise(name) {
  if (pickTarget === 'main') {
    $('#exName').value = name;
    partPick = null;              // 앞 운동에 눌러 둔 부위가 새 운동에 묻어가지 않게
    updateExHint();
  } else {
    const input = $(`[data-pn="${pickTarget}"]`);
    if (input) {
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));   // 슈퍼세트 칸은 input 이벤트로 표·안내를 채운다
    }
  }
  closePicker();
}

// ---------- 도움말 ----------
// 설명을 화면 곳곳에 적어 두면 글 벽이 된다(사용자: "주석 같은 게 많아 정돈이 안 돼 보인다").
// 설명은 전부 여기 모으고, 화면에는 지금 눌러야 할 것만 남긴다. 기능을 더하면 이 표에 한 줄 적을 것.
const HELP = [
  ['운동 기록', `운동은 <b>지금</b> 탭에서 넣어요. 이름을 치면 <b>지난번 기록</b>이 한 줄 뜨고, 그 줄을 누르면 그 운동의 전체 기록(최고 기록·그래프·지난 기록들)이 열려요. 넣으면 <b>운동</b> 탭에 카드로 들어가고, 세트 완료 체크는 거기서 해요.
    여러 종목을 연달아 넣어도 탭이 바뀌지 않고, 폼 아래 한 줄로 오늘 넣은 운동을 보여 줘요(누르면 운동 탭으로).
    <br>운동 이름 칸 옆 <b>목록</b>을 누르면 운동 200여 가지를 부위별로 볼 수 있어요. 내가 한 운동이 위에 오고,
    "사레레"·"렛풀"처럼 줄임말로도 찾을 수 있어요.
    <br>이름을 조금 다르게 적어도(사레레 = 사이드레터럴레이즈, 벤치 프레스 = 벤치프레스) <b>같은 운동으로 묶여서</b>
    지난 기록·최고 기록·그래프가 이어져요. 적은 이름은 그대로 보여요.
    <br>운동을 넣을 때 이름 아래 <b>부위 버튼 8개</b> 중 하나를 누르면 그 부위로 기록돼요.
    안 누르면 이름으로 짐작한 부위가 쓰여요(풀오버처럼 가슴인지 등인지 애매한 건 직접 눌러 주세요).
    한 번 고르면 같은 이름의 운동에 계속 적용되고, 카드를 열어 바꿀 수도 있어요.
    <br>운동 폼에서 <b>세트 번호</b>를 누르면 워밍업 세트가 되고, <b>↘</b>를 누르면 그 세트에 무게를 내려 이어 한 드롭세트가 붙어요.
    <br>카드는 <b>종목과 세트 수만</b> 보이게 접혀 있어요. 카드를 누르면 열려서 세트별 중량·횟수를 적을 수 있어요.
    <br>세트 번호를 누르면 완료 체크가 되고, 체크한 세트만 볼륨·소모 칼로리에 들어가요(하나도 안 하면 전체를 세요).
    <br><b>W</b>는 워밍업 세트라 기록·볼륨에서 빠지고, <b>↘</b>는 무게를 내려 이어 한 드롭세트예요.
    <br><b>맨몸 운동</b>(풀업·딥스·푸시업·맨몸스쿼트…)은 <b>체중의 일정 비율을 볼륨에</b> 넣어 세요.
    풀업·딥스는 체중 전체, 푸시업은 64%, 맨몸스쿼트는 77%처럼 종목마다 달라요(힘판 실측과 논문 값이에요).
    최고 기록은 그대로 <b>횟수</b>로 따져요 — 체중이 바뀌어도 지난 기록이 흔들리지 않게요.
    <br><b>어시스트 풀업·딥스 머신</b>은 기구에 보이는 <b>보조 무게를 그대로</b> 적으세요(비우면 보조 없이예요).
    체중에서 빼서 세니까 보조를 줄이면 볼륨이 올라가고, 워밍업·드롭·과부하 제안도 모두 "보조를 줄이는" 쪽으로 나와요.
    <br>세트 수는 <b>−/+</b>로 바꿔요. 줄였다가 다시 늘리면 적어 둔 세트가 그대로 돌아와요.
    <br><b>휴식 타이머</b>는 화면 아래 늘 떠 있는 <b>휴식</b> 버튼이에요. 누르면 바로 켜지고, 세트 번호를 눌러 완료해도 저절로 켜져요.
    <b>휴식</b> 시간은 운동마다 정해요(스쿼트 3분, 컬 1분처럼). 다음에 같은 운동을 넣으면 지난번 휴식으로 채워져요.
    <br>휴식 버튼의 시간은 <b><b>지금</b> 탭에 적고 있는 운동</b>을 따라가요 — 거기에 벤치프레스를 적으면 벤치프레스의 휴식이 뜨고, 다른 운동으로 바꾸면 같이 바뀌어요.
    쉬는 동안 <b>−10초 · +10초</b>로 그 세트만 늘리거나 줄일 수 있어요(그 운동의 휴식 시간은 그대로예요).
    <br><b>원판</b>: 바벨 운동은 다음 세트 무게를 "한쪽 20 · 10"처럼 알려줘요. 누르면 계산기가 열리고, 바 무게와 헬스장에 있는 원판을 정할 수 있어요.
    <br><b>워밍업 자동</b>(운동 폼)이나 카드의 첫 <b>+ 워밍업</b>은 1세트 무게를 보고 워밍업을 한 번에 짜요(바벨은 빈 바 → 40% → 60% → 80%).
    <br><b>날짜 옮기기</b>: 다른 날에 잘못 적었으면 카드 아래 <b>날짜 옮기기</b>(슈퍼세트는 묶음째), 식단 줄의 달력 버튼, 기록 탭 달력의 <b>다른 날로 옮기기</b>(그 날 운동 전부)로 옮겨요.
    <br>지난 운동을 통째로 가져오려면 <b>기록</b> 탭 달력에서 그 날을 누르고 <b>↩ 오늘 운동으로 불러오기</b>.
    <br><b>운동 시간</b>은 왼쪽 위 <b>三 메뉴</b>에 있어요. 시작하면 창을 닫아도 계속 재고, 도는 동안은 三에 점이 떠요(끝내기를 잊지 않게). 밝기 바꾸기·도움말도 거기 있어요.`],
  ['식단은 선택이에요', `식단은 안 적어도 운동 기록과 통계는 그대로 돌아가요. 적고 싶은 날만 적으세요.
    <br>가장 빠른 길은 <b>사진으로 기록하기</b>예요. 이름을 비워 두고 사진을 고르면 무슨 음식인지 알아서 찾아 넣어요.
    <br>사진은 이 기기 밖으로 나가지 않아요. 처음 한 번만 AI 모델(약 50MB)을 받아요.
    <br>식판·상차림처럼 음식이 여럿인 사진은 <b>찾은 음식 목록</b>이 먼저 떠요. 틀린 줄은 이름을 눌러 고치고 ✕로 빼고, 빠진 반찬은 사진을 톡 치면 더해져요. <b>넣기</b>를 눌러야 기록에 들어가요.
    이름을 고칠 때 몇 글자만 쳐도 아래에 음식 후보가 떠요. 고친 이름은 <b>그 자리만 따로 배워서</b> 다음부터 같은 반찬을 더 잘 맞혀요.
    <br>양은 사진으로 알 수 없어서 <b>지난번 먹은 양</b>으로 넣어요. 다르면 숫자만 고치면 돼요.
    <br>음식 이름은 몇 글자만 쳐도 아래에 후보가 떠요(자주 먹은 음식이 위, '가ㅈ'처럼 치는 중이어도). 누르면 지난번 양까지 채워져요.
    <br>지난 식단을 그대로 가져오려면 <b>기록</b> 탭 달력에서 그 날을 누르고 <b>↩ 오늘 식단으로 불러오기</b>.
    <br><b>하루 목표</b>: 다이어트·유지·벌크업을 고르면 목표를 계산해요. 칼로리 = 기초대사 × 1.2(운동을 뺀 하루 생활)에 다이어트 −500 / 벌크업 +300(기초대사 아래로는 안 내림), 운동한 날은 소모 칼로리만큼 더 먹을 수 있어요.
    단백질 = 체중 × 2.0g(다이어트) / 1.6g(유지) / 1.8g(벌크업). 기초대사는 <b>내 정보</b>(성별·나이·키)가 있으면 Mifflin-St Jeor 식, 없으면 체중 × 22로 어림해요. <b>직접</b>을 고르면 숫자를 적을 수 있어요.`],
  ['소모 칼로리', `운동 종류별 MET × 체중 × 운동 시간으로 낸 <b>추정치</b>예요. 시간을 안 적으면 세트당 3분으로 봐요.
    <br>MET(운동 강도)는 운동 이름으로 자동 추정해요. 안 맞으면 카드를 열어 직접 고칠 수 있고, 같은 이름의 운동에 모두 적용돼요.
    <br>식단 탭 하루 목표에서 <b>목표 + 소모 − 섭취 = 남은 칼로리</b>로 알려줘요.
    <br>체중 칸엔 마지막으로 적은 체중이 들어가 있어요. 바뀌었을 때만 고치면 그 날 체중으로 기록돼요.
`],
  ['세트 강도 (몇 개 더?)', `세트를 완료하면 그 세트 아래에 <b>몇 개 더?</b> 0 · 1 · 2 · 3+ 가 떠요. 그 세트 뒤에 몇 개 더 할 수 있었는지 누르면 돼요(안 눌러도 괜찮아요).
    다음번 제안이 이걸 봐요: 한계(0)까지 간 세트가 있었으면 <b>같은 무게로 한 번 더</b>, 모든 세트에 3개 이상 남았으면 <b>두 단위</b> 올리자고 해요. 같은 걸 다시 누르면 지워져요.`],
  ['유산소', `러닝·사이클·로잉머신처럼 부위가 <b>유산소</b>인 운동은 세트 표가 <b>시간(분)·거리(km)</b>로 바뀌어요. 목록에 없는 운동이면 운동 폼의 부위 버튼에서 <b>유산소</b>를 누르세요.
    인터벌은 세트를 나눠 적으면 돼요. 소모 칼로리는 적은 시간으로 계산하고, 카드·기록엔 페이스(1km에 몇 분)가 같이 나와요.
    예전에 무게×횟수로 적어 둔 유산소 기록은 그 모양 그대로 보여요.`],
  ['끼니 세트', `늘 같이 먹는 것은 끼니째 저장해 두세요. 식단 목록의 끼니 이름 옆 <b>세트로 저장</b>(두 개 이상일 때) → 이름을 정하면,
    다음부터 식단 폼의 끼니 고르기 아래 버튼 한 번으로 그 음식들이 <b>위에서 고른 끼니</b>에 다 들어가요. 칼로리는 저장할 때 값 그대로예요.
    같은 이름으로 다시 저장하면 바뀌고, 맨 아래 <b>끼니 세트</b>에서 지울 수 있어요. 잘못 넣었으면 되돌리기.`],
  ['몸 변화', `三 메뉴 → <b>몸 변화</b>에 체중·체지방률·골격근량·허리 둘레를 날짜별로 적어요(인바디 결과를 옮겨 적으면 돼요). 칸이 비어 있으면 지난 값이 흐리게 보여요.
    체중만으론 근육이 늘고 지방이 빠지는 변화가 안 보여서 지표마다 그래프를 따로 봐요. <b>눈바디</b>는 같은 자세로 찍은 사진을 날짜별로 모아 전·후 둘을 나란히 견줘요.
    사진은 이 기기에만 있고 평소 동기화엔 안 들어가요(<b>사진까지 내보내기</b>로 옮겨요).`],
  ['정체 알림', `같은 운동의 1RM이 <b>3번 연속</b> 그 전 최고를 못 넘고 열흘 넘게 이어지면, 운동 폼·카드에 <b>한 주 가볍게(무게 −10%)</b> 하거나 비슷한 다른 운동으로 바꿔 보라고 알려요.
    무게를 올리라는 제안이 뜰 때는 안 뜨고(올릴 수 있으면 정체가 아니니까), 한 주 안에 몰아서 한 건 정체로 안 봐요.`],
  ['처음 설정', `처음 열면 목표 → 내 정보 → 운동 방식을 물어요. 초보 프로그램(전신·상하체·3분할·밀기/당기기/하체)을 고르면 분할과 쉬는 요일, 날마다의 운동 목록이 들어가서
    운동 탭의 <b>오늘은 ○○ 차례</b>에서 <b>루틴으로 시작</b>을 누르면 돼요. 무게는 비어 있고, 다음번부터 지난 기록을 따라가요. 이 도움말 맨 아래에서 다시 할 수 있어요.`],
  ['오운완 카드', `운동 카드 아래(완료한 세트가 있을 때)·기록 탭 달력의 그 날 보기에서 <b>오운완 카드</b>를 누르면 그 날 운동이 이미지 한 장으로 나와요.
    시간·볼륨·세트·소모와 운동마다 가장 센 세트, 신기록(PR)이 들어가요. <b>공유</b>로 인스타 스토리·카톡에 바로 올리거나 <b>이미지 저장</b>으로 사진첩에 저장하세요.`],
  ['기록·통계', `달력에서 날짜를 누르면 그 날 운동이 아래에 펼쳐져요. 달력 위 돋보기로 운동·음식·메모를 검색할 수 있어요.
    <br>부위별 밸런스와 주간 목표 세트는 <b>최근 7일</b>을 볼 때만 견줘요. 비워두면 목표 없이 세트 수만 봐요.
    <br>최고 기록과 중량 그래프는 1RM(추정 1회 최대 중량)으로 견줘요. 100kg×1회와 90kg×8회를 바르게 비교하려고요.
    <br><b>체중 그래프</b>·<b>1RM 그래프</b>는 三 메뉴에 있어요. 기간(7·30·90일)은 기록 탭과 같이 바뀌어요.`],
  ['백업과 기기 옮기기', `기록은 <b>이 기기 브라우저 안에만</b> 있어요. 기기를 바꾸거나 앱을 지우면 사라져요.
    <br>옮길 땐 三 메뉴 → <b>동기화·백업</b>의 <b>내보내기</b>로 받은 파일을 다른 기기에서 <b>가져오기</b> 하세요. 합쳐지니까 기록이 사라지지 않아요.
    <br>사진은 평소 동기화·내보내기에 들어가지 않아요(파일이 너무 커져서요). <b>사진까지 내보내기</b>를 따로 쓰세요.
    <br>아이폰 사파리는 7일 동안 안 연 사이트의 저장 공간을 지워요. <b>홈 화면에 추가</b>해서 쓰는 걸 권해요.`],
  ['Claude 연결 (구글 드라이브)', `三 메뉴 → <b>동기화·백업</b>의 <b>Claude 연결</b>을 해 두면 기록을 고칠 때마다 내 구글 드라이브 <b>fitness-log</b> 폴더에
    <b>운동 기록 (fitness-log)</b> 문서(Claude가 읽기 좋은 정리)와 기록 파일 전체가 저장돼요.
    claude.ai에 구글 드라이브를 연결해 두고 "드라이브의 운동 기록 읽어줘"라고 하면 Claude가 최신 기록을 봐요.
    <br>만드는 법(PC에서 한 번, 5분): ① <b>스크립트 복사</b> → ② script.google.com <b>새 프로젝트</b>에 붙여넣고 저장
    → ③ <b>배포 → 새 배포 → 웹 앱</b>, 실행: 나 / 액세스: <b>모든 사용자</b> → 배포하고 권한 허용("확인되지 않은 앱"이면 고급 → 이동)
    → ④ 나온 <b>웹 앱 URL</b>을 <b>연결하기</b>에 붙여넣고 비밀번호를 정해요. 다른 기기에서도 같은 주소·비밀번호를 넣으면 돼요.
    <br>주소·비밀번호는 이 기기에만 저장되고 백업 파일에는 들어가지 않아요. 연결 없이도 <b>글로 복사</b>로 같은 정리를 Claude 대화에 붙여넣을 수 있어요.`],
];
function openHelp() {
  $('#helpBody').innerHTML = HELP.map(([title, body], i) => `<details class="help" ${i === 0 ? 'open' : ''}>
    <summary>${title}</summary>
    <p class="hint">${body}</p>
  </details>`).join('') + '<button type="button" class="wide-btn help-onboard" data-onboard-open>처음 설정 다시 하기 (목표 · 운동 방식)</button>';
  $('#helpSheet').hidden = false;
  layerOpened('help');
}
function closeHelp(fromPop = false) {
  if ($('#helpSheet').hidden) return;
  $('#helpSheet').hidden = true;
  layerClosed('help', fromPop);
}


// 이 기기의 화면 상태. 휴대폰은 다른 앱을 쓰다 오면 탭을 새로 여는 일이 잦아서,
// 휴식 타이머를 되살릴 수 있게 따로 적어 둔다. (기록이 아니라서 동기화·백업엔 안 들어간다)
const UI_KEY = 'fitness-log-ui';
function readUi() {
  try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch { return {}; }   // 깨졌으면 없는 셈 친다
}
function saveUi(extra = {}) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({ ...readUi(), restEndAt, ...extra }));
  } catch { /* 저장 공간이 막혀도 앱은 돈다 */ }
}
function restoreUi() {
  const ui = readUi();
  const left = Math.ceil((Number(ui.restEndAt) - Date.now()) / 1000);
  if (left > 0) startRest(left);
}

// ---------- 기록 보호 ----------
// 기록은 이 기기 브라우저 안에만 있다. 그런데
//  · 아이폰 사파리는 7일 동안 안 연 사이트의 저장 공간을 지운다 (홈 화면에 추가한 앱은 예외).
//  · 아이폰 홈 화면 앱은 사파리와 저장 공간을 따로 쓴다 — 사파리에서 쓰다 설치하면 빈 화면으로 시작한다.
//  · 어느 브라우저든 기기 공간이 모자라면 지울 수 있다 (persist를 받아 두면 예외).
// 그래서 ① "지우지 마"를 요청하고 ② 아이폰이면 옮기는 순서까지 안내하고 ③ 사본이 오래되면 알린다.
const BACKUP_DAYS = 14;              // 다른 곳에 사본이 이만큼 없으면 알린다
const DAY_MS = 86400000;
let storagePersisted = null;         // true/false, 지원 안 하면 null
let persistTried = false;

function isStandalone() {
  return navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
}
function isIOS() {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);   // 아이패드는 맥인 척한다
}
function recordedDays() {
  return Object.keys(state.days).filter((d) => !isEmptyDay(state.days[d])).length;
}
// 이 기기 밖에 있는 가장 최근 사본 (파일 자동 저장·Gist·구글 드라이브·내보내기·공유)
function lastCopyAt() {
  return Math.max(Number(sync?.lastGist) || 0, Number(sync?.lastFile) || 0, Number(sync?.lastDrive) || 0, Number(readUi().lastExport) || 0);
}
function markBackup() {
  saveUi({ lastExport: Date.now() });
  renderSafety();
}
function snoozeSafety(kind, days) {
  saveUi({ snooze: { ...(readUi().snooze || {}), [kind]: Date.now() + days * DAY_MS } });
  renderSafety();
}

async function protectStorage({ ask = false } = {}) {
  const sm = navigator.storage;
  if (!sm?.persisted) { storagePersisted = null; renderSafety(); return; }
  try {
    storagePersisted = await sm.persisted();
    // 크롬·사파리는 조용히 판단하지만 파이어폭스는 권한 창을 띄운다 — 거기선 버튼을 눌렀을 때만 묻는다
    const quiet = !/Firefox\//.test(navigator.userAgent);
    if (!storagePersisted && sm.persist && (ask || (quiet && recordedDays()))) storagePersisted = await sm.persist();
  } catch { storagePersisted = null; }
  renderSafety();
}

// 한 번에 알림 하나만. 기록을 잃을 위험이 큰 것부터.
function safetyNotice() {
  const ui = readUi();
  const snoozed = (k) => Number(ui.snooze?.[k]) > Date.now();
  const days = recordedDays();
  if (isIOS() && !isStandalone() && !snoozed('ios')) return { kind: 'ios', days };
  if (isIOS() && isStandalone() && !days && !snoozed('import')) return { kind: 'import' };
  const last = lastCopyAt();
  if (days >= 7 && Date.now() - last > BACKUP_DAYS * DAY_MS && !snoozed('backup')) return { kind: 'backup', last };
  if (storagePersisted === false && installPrompt && !isStandalone() && !snoozed('install')) return { kind: 'install' };
  return null;
}

function renderSafety() {
  if (!persistTried && recordedDays()) { persistTried = true; protectStorage(); }   // 기록이 처음 생기면 한 번 요청
  const n = safetyNotice();
  const box = $('#safetyBanner');
  box.hidden = !n;
  box.classList.toggle('info', n?.kind === 'import' || n?.kind === 'install');   // 위험 경고만 빨간 테두리
  if (n?.kind === 'ios') {
    box.innerHTML = n.days
      ? `<p><b>홈 화면에 추가해야 기록이 안전해요.</b> 사파리는 7일 동안 안 연 사이트의 기록을 지울 수 있어요.</p>
         <ol>
           <li><b>기록 파일 저장</b> — 홈 화면 앱은 사파리와 기록을 따로 써서 빈 화면으로 시작해요</li>
           <li>공유 버튼 <b>⬆︎</b> → <b>홈 화면에 추가</b></li>
           <li>홈 화면 앱을 열면 뜨는 <b>파일 가져오기</b>로 저장한 파일 고르기</li>
         </ol>
         <div class="safety-btns"><button class="primary" data-safety="save">① 기록 파일 저장</button><button data-safety-snooze="ios:3">나중에</button></div>`
      : `<p><b>기록을 시작하기 전에 홈 화면에 추가하세요.</b> 아이폰 사파리는 7일 동안 안 연 사이트의 기록을 지울 수 있는데, 홈 화면 앱은 예외예요.
         아래 공유 버튼 <b>⬆︎</b> → <b>홈 화면에 추가</b> → 홈 화면 아이콘으로 여세요.</p>
         <div class="safety-btns"><button data-safety-snooze="ios:3">나중에</button></div>`;
  } else if (n?.kind === 'import') {
    box.innerHTML = `<p><b>사파리에서 쓰던 기록이 있나요?</b> 홈 화면 앱은 사파리와 기록을 따로 써요. 사파리에서 저장해 둔 파일을 가져오면 이어서 쓸 수 있어요.</p>
      <div class="safety-btns"><button class="primary" data-safety="import">파일 가져오기</button><button data-safety-snooze="import:30">새로 시작할게요</button></div>`;
  } else if (n?.kind === 'backup') {
    box.innerHTML = `<p><b>다른 곳에 사본을 둔 지 ${n.last ? `${Math.floor((Date.now() - n.last) / DAY_MS)}일 됐어요` : '한 번도 없어요'}.</b>
      기록은 이 기기 안에만 있어서, 폰을 잃어버리거나 브라우저 데이터를 지우면 같이 사라져요.</p>
      <div class="safety-btns"><button class="primary" data-safety="save">지금 백업</button><button data-safety-snooze="backup:3">나중에</button></div>`;
  } else if (n?.kind === 'install') {
    box.innerHTML = `<p><b>앱으로 설치하면 기록이 더 안전하게 보관돼요.</b> 지금은 기기 공간이 모자라면 브라우저가 지울 수 있어요.</p>
      <div class="safety-btns"><button class="primary" data-safety="install">설치</button><button data-safety-snooze="install:14">나중에</button></div>`;
  }
  renderSafetyStatus();
}

// 백업 카드 안의 현재 상태
function renderSafetyStatus() {
  const last = lastCopyAt();
  const where = !last ? '' : last === Number(sync?.lastFile) ? ' (파일 자동 저장)' : last === Number(sync?.lastGist) ? ' (Gist)'
    : last === Number(sync?.lastDrive) ? ' (구글 드라이브)' : ' (내보내기)';
  const stale = Date.now() - last > BACKUP_DAYS * DAY_MS;
  $('#safetyStatus').innerHTML = `
    <li class="${storagePersisted ? 'ok' : 'warn'}">${storagePersisted ? '이 기기: 브라우저가 지우지 않게 보호됨'
      : storagePersisted === false ? `이 기기: 공간이 모자라면 브라우저가 지울 수 있어요 <button class="link-btn" data-safety="persist">보호 요청</button>`
      : '이 브라우저는 보호 요청을 지원하지 않아요'}</li>
    <li class="${isStandalone() || !isIOS() ? 'ok' : 'warn'}">${isStandalone() ? '홈 화면 앱으로 열었어요'
      : isIOS() ? '사파리로 열었어요 — 7일 동안 안 열면 지워질 수 있어요 (홈 화면에 추가 권장)' : '브라우저로 열었어요'}</li>
    <li class="${stale ? 'warn' : 'ok'}">마지막 사본: ${last ? `${fmtAgo(last)}${where}` : '아직 없음'}</li>`;
}

// 백업: 휴대폰은 공유 창(파일 앱·드라이브·카톡 등에 저장), 아니면 내려받기
async function saveBackupNow() {
  if (typeof canShare === 'function' && canShare()) await shareBackup();
  else { downloadJson(state, `fitness-log-${todayStr()}.json`); markBackup(); }
}

// ---------- 운동 상세 "기록" 화면 ----------
// 모드 셋 — lift(무게·볼륨·1RM) · body(맨몸, 횟수) · cardio(시간·거리).
// 운동에 따라 보고 싶은 숫자가 달라서 머리 숫자·타일·그래프·표 머리가 전부 이걸 따른다.
function exSheetMode(name, log) {
  if (isCardioName(name) && log.some((x) => cardioMode(x.w))) return 'cardio';
  // 세트에 **적힌** 무게로 가른다. volumeOf로 가르면 맨몸 운동이 체중 볼륨 때문에 lift가 되어
  // "최고 1RM 0kg"이 뜬다 (맨몸의 PR은 횟수로 따지기로 했다).
  return log.some((x) => hasOwnLoad(x.w)) ? 'lift' : 'body';
}

// 세트 하나의 총 횟수 (드롭까지)
function setReps(s) {
  return segsOf(s).reduce((n, g) => n + (Number(g.reps) || 0), 0);
}

// 날짜마다 대표 숫자 하나 (오래된 날부터) — 그래프·머리 숫자·늘어난 양·PR 사다리가 같이 쓴다.
// lift는 그 날 최고 1RM, body는 그 날 최고 횟수, cardio는 그 날 합(거리 또는 시간).
function exSeries(log, mode, field = 'km') {
  const by = new Map();
  for (const { date, w } of log) {
    const v = mode === 'cardio'
      ? (by.get(date) || 0) + (cardioMode(w) ? nonNeg(cardioSum(w)[field]) : 0)
      : Math.max(by.get(date) || 0, 0, ...countedSets(w).map((s) =>
        (mode === 'lift' ? oneRM(Number(s.weight) || 0, Number(s.reps) || 0) : Number(s.reps) || 0)));
    by.set(date, Math.round(v * 100) / 100);
  }
  return [...by].filter(([, v]) => v > 0).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => ({ date, value }));
}

const EX_WEEKS = 12;   // 운동 상세의 "최근 12주" 띠
// 주마다 몇 번 했는지 — "꾸준히 했나"는 1RM 선 그래프로는 안 보인다
function exWeekBars(dates) {
  const end = weekStart(currentDate);
  const weeks = [];
  for (let i = EX_WEEKS - 1; i >= 0; i--) weeks.push(shiftDate(end, -7 * i));
  const n = new Map(weeks.map((w) => [w, 0]));
  for (const date of new Set(dates)) {
    const ws = weekStart(date);
    if (n.has(ws)) n.set(ws, n.get(ws) + 1);
  }
  const max = Math.max(1, ...n.values());
  return `<div class="freq">${weeks.map((w) => {
    const c = n.get(w);
    return `<span class="freq-col" title="${fmtDate(w)} 주 · ${c ? `${c}번` : '안 함'}">${
      c ? `<i style="height:${Math.max(16, Math.round((c / max) * 100))}%"></i>` : ''}</span>`;
  }).join('')}</div>
    <div class="freq-foot"><span>${fmtDate(weeks[0])}</span><span>${fmtDate(end)} 주</span></div>`;
}

function renderExSheet() {
  const name = exSheetName;
  const log = exerciseLog(name);
  $('#exSheet').hidden = false;
  $('#exSheetTitle').textContent = name;
  if (!log.length) {
    $('#exSheetBody').innerHTML = '<p class="muted">아직 이 운동 기록이 없어요.</p>';
    return;
  }

  const mode = exSheetMode(name, log);
  const dates = [...new Set(log.map((x) => x.date))];        // 최근부터
  const pr = personalBest(name);
  const sets = log.reduce((n, x) => n + countedSets(x.w).length, 0);
  const vol = log.reduce((v, x) => v + volumeOf(x.w, x.date), 0);
  const reps = log.reduce((n, x) => n + countedSets(x.w).reduce((r, s) => r + setReps(s), 0), 0);
  const tot = log.reduce((a, x) => {
    const c = cardioMode(x.w) ? cardioSum(x.w) : { min: 0, km: 0 };
    return { min: Math.round((a.min + c.min) * 10) / 10, km: Math.round((a.km + c.km) * 100) / 100 };
  }, { min: 0, km: 0 });

  // 유산소는 거리를 적었을 때만 거리로 본다 (시간만 적는 사람도 있다)
  let series = exSeries(log, mode);
  const cardioKm = mode !== 'cardio' || series.length > 0;
  if (!cardioKm) series = exSeries(log, mode, 'min');

  const unit = mode === 'cardio' ? (cardioKm ? 'km' : '분') : mode === 'lift' ? 'kg' : '회';
  const best = series.reduce((b, p) => (!b || p.value > b.value ? p : b), null);
  const grew = series.length >= 2 ? Math.round((best.value - series[0].value) * 10) / 10 : null;

  // ── 머리: 그 운동에서 가장 보고 싶은 숫자 하나 + 처음보다 얼마나 늘었나 ──
  const heroLabel = mode === 'cardio' ? (cardioKm ? '가장 멀리' : '가장 오래')
    : mode === 'lift' ? '최고 1RM' : '최고 횟수';
  const heroSub = [best ? fmtDate(best.date) : '', mode === 'lift' && pr ? `${pr.weight}kg × ${pr.reps}회` : '']
    .filter(Boolean).join(' · ');
  const hero = `<div class="ex-hero">
      <div class="ex-hero-main">
        <span class="ex-hero-label">${heroLabel}</span>
        <strong class="ex-hero-value">${best ? best.value.toLocaleString() : '-'}${best ? `<small>${unit}</small>` : ''}</strong>
        ${heroSub ? `<span class="ex-hero-sub">${heroSub}</span>` : ''}
      </div>
      ${grew === null ? '' : `<div class="ex-hero-side">
        ${/* 머리 숫자가 "최고"라서 늘어난 양은 음수가 될 수 없다 (0이면 읽을 게 없어 숨긴다) */ ''}
        ${grew === 0 ? '' : `<span class="ex-delta">+${grew.toLocaleString()}${unit}</span>`}
        <span class="muted">처음 ${series[0].value.toLocaleString()}${unit}</span>
      </div>`}
    </div>`;

  const tiles = mode === 'cardio'
    ? [['총 시간', Math.round(tot.min).toLocaleString(), '분'],
      ['총 거리', (Math.round(tot.km * 10) / 10).toLocaleString(), 'km'],
      ['평균 페이스', paceText(tot.min, tot.km) || '-', '']]
    : mode === 'lift'
      ? [['총 세트', sets.toLocaleString(), ''],
        ['총 볼륨', Math.round(vol).toLocaleString(), 'kg'],
        ['한 번 평균', Math.round(vol / dates.length).toLocaleString(), 'kg']]
      : [['총 세트', sets.toLocaleString(), ''],
        ['총 횟수', reps.toLocaleString(), '회'],
        // 맨몸 운동은 체중으로 볼륨이 나온다 — 이 기능으로 생긴 숫자를 볼 자리가 여기다
        bwRatio(name) ? ['총 볼륨', Math.round(vol).toLocaleString(), 'kg']
          : ['한 번 평균', Math.round(reps / dates.length).toLocaleString(), '회']];

  const chartHead = mode === 'cardio' ? (cardioKm ? '거리 그래프' : '시간 그래프')
    : mode === 'lift' ? '1RM 그래프' : '최고 횟수 그래프';
  const chart = series.length >= 2
    ? lineChart(series, { unit, cls: 'l', fmt: mode === 'cardio' && cardioKm ? (v) => v.toFixed(1) : undefined })
    : `<p class="muted">${series.length ? '기록이 하나뿐이라 아직 선이 안 그려져요.'
      : mode === 'cardio' ? '시간·거리를 적으면 그려져요.' : '무게도 횟수도 안 적혀 있어요.'}</p>`;

  // 예전 기록을 넘긴 날만 PR (처음 해 본 날은 비교할 게 없다 — 달력·정리 글과 같은 규칙)
  const prDates = new Set();
  let run = 0;
  for (const p of series) {
    if (p.value > run) { if (run > 0) prDates.add(p.date); run = p.value; }
  }

  // ── 기록 표: 날짜 · 그 날 가장 센 세트 · 세트 수 · 볼륨(막대) ──
  // 어시스트는 적은 무게가 부하가 아니다. 운동마다 한 번만 판별한다 — 세트 루프 안에서 metKey를 거치면 느리다.
  const topWeigh = prWeigher(name);
  const rowAmt = (w, date) => (mode === 'cardio' ? nonNeg(cardioSum(w)[cardioKm ? 'km' : 'min'])
    : mode === 'lift' ? volumeOf(w, date)
      : countedSets(w).reduce((n, s) => n + setReps(s), 0));
  const shown = log.slice(0, SHEET_ROWS);
  const amtMax = Math.max(1, ...shown.map((x) => rowAmt(x.w, x.date)));
  const head = mode === 'cardio'
    ? ['날짜', cardioKm ? '시간' : '거리', '페이스', cardioKm ? '거리' : '시간']
    : ['날짜', '최고 세트', '세트', mode === 'lift' ? '볼륨' : '횟수'];

  const rows = shown.map(({ date, w }) => {
    const counted = countedSets(w);
    const chips = setChipList(w);
    const amt = rowAmt(w, date);
    let mid;
    if (mode === 'cardio') {
      const c = cardioSum(w);
      const left = cardioKm ? (c.min ? `${Math.round(c.min)}<i>분</i>` : '<i>-</i>')
        : (c.km ? `${c.km}<i>km</i>` : '<i>-</i>');
      mid = `<span class="ex-top">${left}</span><span class="ex-pace">${paceText(c.min, c.km) || '-'}</span>`;
    } else {
      // 그 날 가장 센 세트 (1RM 기준, 맨몸은 횟수)
      const top = counted.slice().sort((a, b) =>
        (oneRM(topWeigh(b), Number(b.reps) || 0) - oneRM(topWeigh(a), Number(a.reps) || 0))
        || ((Number(b.reps) || 0) - (Number(a.reps) || 0)))[0];
      const topText = !top ? '<i>-</i>'
        : Number(top.weight) ? `${Number(top.weight)}<i>kg×${Number(top.reps) || 0}</i>`
          : `${Number(top.reps) || 0}<i>회</i>`;
      mid = `<span class="ex-top">${topText}</span><span class="ex-n">${counted.length}</span>`;
    }
    const amtText = amt
      ? `${unit === 'km' ? Math.round(amt * 10) / 10 : Math.round(amt).toLocaleString()}<i>${unit}</i>`
        + `<span class="bar"><span style="width:${Math.max(3, Math.round((amt / amtMax) * 100))}%"></span></span>`
      : '<i>-</i>';
    const prBadge = prDates.has(date) ? '<span class="cal-pr" title="예전 기록을 넘긴 날">PR</span>' : '';
    return `<div class="ex-rec">
      <div class="ex-tr">
        <span class="ex-when"><button type="button" class="ex-date" data-goto="${date}">${fmtDate(date)}</button>${prBadge}</span>
        ${mid}
        <span class="ex-amt">${amtText}</span>
      </div>
      ${chips.length > 1 ? `<div class="cal-sets">${chips.join('')}</div>` : ''}
    </div>`;
  }).join('');

  const notes = log.filter((x) => x.w.note);

  $('#exSheetBody').innerHTML = `
    ${hero}
    <div class="ex-tags">
      <span class="ex-tag on">${partLabel(partOf(name))}</span>
      <span class="ex-tag">MET ${metOf(name)}</span>
      <span class="ex-tag">${dates.length}번 함</span>
      <span class="ex-tag">마지막 ${restText(dates[0])}</span>
      <span class="ex-tag">처음 ${fmtDate(dates[dates.length - 1])}</span>
    </div>
    <div class="tiles">${tiles.map(([k, v, u]) =>
    `<div class="tile"><span class="muted">${k}</span><strong>${v}${u ? `<small> ${u}</small>` : ''}</strong></div>`).join('')}</div>
    <h4>${chartHead} <span class="muted">(전체 기간)</span></h4>
    ${chart}
    ${dates.length >= 2 ? `<h4>최근 ${EX_WEEKS}주 <span class="muted">(주마다 몇 번)</span></h4>${exWeekBars(dates)}` : ''}
    ${notes.length ? `<h4>메모</h4><div class="ex-memos">${notes.slice(0, SHEET_ROWS).map(({ date, w }) =>
    `<div class="ex-memo"><button type="button" class="ex-date" data-goto="${date}">${fmtDate(date)}</button>
        <span>${esc(w.note)}</span></div>`).join('')}</div>` : ''}
    <h4>기록 ${log.length > SHEET_ROWS ? `<span class="muted">(최근 ${SHEET_ROWS}개)</span>` : ''}</h4>
    <div class="ex-table${mode === 'cardio' ? ' cardio' : ''}">
      <div class="ex-tr ex-th">${head.map((h) => `<span>${h}</span>`).join('')}</div>
      ${rows}
    </div>`;
}

function renderBalance() {
  const counts = new Map(partBalance());
  const total = [...counts.values()].reduce((s, n) => s + n, 0);
  const card = $('#balanceCard');
  if (!total && !Object.keys(state.days).some((d) => state.days[d].workouts.length)) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  // 안 한 부위도 보여야 뭐가 빠졌는지 안다. 오래 쉰 순으로 세워서 바로 "오늘 뭐 하지"가 보이게.
  const names = [...new Set([...MAIN_PARTS, ...counts.keys()])];
  const rows = names.map((part) => {
    const last = lastPartDay(part);
    return { part, n: counts.get(part) || 0, last, rest: last ? daysBetween(last, currentDate) : 999 };
  }).sort((a, b) => b.rest - a.rest || a.n - b.n);

  // 목표는 "주간" 기준이라 7일을 볼 때만 견준다
  const goals = range === 7 ? (state.profile.partGoals || {}) : {};
  const max = Math.max(1, ...rows.map((r) => r.n));
  $('#balanceList').innerHTML = rows.map((r) => {
    const goal = Number(goals[r.part]) || 0;
    const pct = goal ? Math.min(100, Math.round(r.n / goal * 100)) : Math.round(r.n / max * 100);
    return `<div class="bal ${r.rest >= 999 ? 'never' : ''}">
      <span class="bal-name">${r.part}</span>
      <span class="bar ${goal && r.n >= goal ? 'full' : ''}"><span style="width:${pct}%"></span></span>
      <span class="bal-n">${goal ? `${r.n}/${goal}` : (r.n ? r.n + '세트' : '-')}</span>
      <span class="bal-ago">${restText(r.last)}</span>
    </div>`;
  }).join('');

  // 목표를 입력하는 중에 다시 그리면 칸이 통째로 갈려서 입력이 끊긴다.
  // (여기서 return해 버리면 아래 안내 문구까지 건너뛰므로 이 블록만 건너뛴다)
  const goalBox = $('#partGoals');
  if (!goalBox.contains(document.activeElement)) {
    goalBox.innerHTML = MAIN_PARTS.map((p) => `
      <label class="goal-cell">${p}
        <input type="number" inputmode="numeric" min="0" max="60" step="2"
               value="${state.profile.partGoals?.[p] ?? ''}" placeholder="-" data-part-goal="${p}">
      </label>`).join('');
  }

  // 오늘 할 것 추천: 주요 부위 중 가장 오래 쉰 둘
  const due = rows.filter((r) => MAIN_PARTS.includes(r.part) && r.rest >= 2).slice(0, 2);
  const short = Object.keys(goals).filter((p) => (counts.get(p) || 0) < Number(goals[p]));
  $('#balanceHint').innerHTML = due.length
    ? `<b>오늘은 ${due.map((r) => r.part).join('·')} 차례</b>예요. (가장 오래 쉬었어요)` +
      (short.length ? ` · 목표까지 ${short.map((p) => `${p} ${goals[p] - (counts.get(p) || 0)}세트`).join(', ')}` : '')
    : `최근 ${range}일 · 총 ${total}세트`;
}

function renderStreak() {
  const streak = workoutStreak();
  const wk = weeklyCount();
  const goal = Number(state.profile.weeklyGoal) || 3;
  $('#streakTiles').innerHTML = `
    <div class="tile"><span class="muted">이번 주</span><strong>${wk}<small> / ${goal}회</small></strong></div>
    <div class="tile"><span class="muted">연속</span><strong>${streak}<small> 일</small></strong></div>
    <div class="tile"><span class="muted">주간 목표</span>
      <input id="weeklyGoal" type="number" inputmode="numeric" min="1" max="7" value="${goal}"></div>`;
  $('#streakMsg').textContent = wk >= goal
    ? '이번 주 목표를 채웠어요!'
    : `이번 주 ${goal - wk}번 더 하면 목표 달성이에요.`;
}

// 최근 7일과 그 앞 7일을 견줘 한 줄로 정리한다.
function weekReport(endDate = currentDate) {
  const sum = (from, to) => {
    let sets = 0, vol = 0, burn = 0, intake = 0, days = 0, minutes = 0, mealDays = 0;
    for (let d = from; d <= to; d = shiftDate(d, 1)) {
      const day = state.days[d];
      if (!day) continue;
      const w = day.workouts || [];
      if (w.length) days += 1;
      w.forEach((x) => { sets += countedSets(x).length; vol += volumeOf(x, d); minutes += minutesOf(x); });
      burn += dayBurn(d);
      const kcal = dayIntake(day);
      if (kcal) { intake += kcal; mealDays += 1; }   // 안 적은 날까지 나누면 평균이 엉뚱해진다
    }
    return { sets, vol, burn, intake, days, minutes, mealDays };
  };
  const now = sum(shiftDate(endDate, -6), endDate);
  const prev = sum(shiftDate(endDate, -13), shiftDate(endDate, -7));
  const prs = [];
  const prKeys = new Set();     // 다른 이름으로 적은 같은 운동이 두 번 올라오지 않게 (사레레 = 사이드레터럴레이즈)
  for (let i = 0; i < 7; i++) {
    const d = shiftDate(endDate, -i);
    (state.days[d]?.workouts || []).forEach((w) => {
      if (exBest(w.name, d).prId !== w.id) return;
      if (prKeys.has(metKey(w.name))) return;
      prKeys.add(metKey(w.name));
      prs.push(w.name);
    });
  }
  return { now, prev, prs };
}
function pctText(now, prev) {
  if (!prev) return now ? ' <span class="up">(새로)</span>' : '';
  const diff = Math.round((now - prev) / prev * 100);
  if (!diff) return ' <span class="muted">(지난주와 같음)</span>';
  return ` <span class="${diff > 0 ? 'up' : 'down'}">(${diff > 0 ? '+' : ''}${diff}%)</span>`;
}

function renderReport() {
  const { now, prev, prs } = weekReport();
  const card = $('#reportCard');
  if (!now.days && !prev.days) { card.hidden = true; return; }
  card.hidden = false;
  $('#reportBody').innerHTML = `
    <div class="item"><span>운동한 날</span><strong>${now.days}일${pctText(now.days, prev.days)}</strong></div>
    <div class="item"><span>총 세트</span><strong>${now.sets}세트${pctText(now.sets, prev.sets)}</strong></div>
    <div class="item"><span>총 볼륨</span><strong>${now.vol.toLocaleString()} kg${pctText(now.vol, prev.vol)}</strong></div>
    <div class="item"><span>운동 시간</span><strong>${now.minutes}분${pctText(now.minutes, prev.minutes)}</strong></div>
    <div class="item"><span>소모 칼로리</span><strong>${now.burn.toLocaleString()} kcal${pctText(now.burn, prev.burn)}</strong></div>
    ${now.mealDays ? `<div class="item"><span>평균 섭취 <span class="muted">(적은 ${now.mealDays}일)</span></span><strong>${Math.round(now.intake / now.mealDays)} kcal${pctText(Math.round(now.intake / now.mealDays), prev.mealDays ? Math.round(prev.intake / prev.mealDays) : 0)}</strong></div>` : ''}
    ${prs.length ? `<p class="tip">이번 주 신기록: ${prs.map(esc).join(', ')}</p>` : ''}`;
}

// 기간을 날짜/주 단위로 쪼개 그 부위의 볼륨을 더한다.
// 7일이면 하루씩, 그보다 길면 한 주씩 묶어야 막대가 너무 잘아지지 않는다.
// 묶음은 보고 있는 날에서 거꾸로 센다. 앞에서부터 세면 기간이 step으로 딱 나뉘지 않을 때
// 오늘이 들어 있는 마지막 며칠이 빠져서, 방금 한 운동이 그래프에 안 나온다.
function partVolumeBuckets(part, days = range, endDate = currentDate) {
  const step = days <= 7 ? 1 : 7;
  const out = [];
  for (let i = 0; i < days; i += step) {
    const to = shiftDate(endDate, -i);
    const from = shiftDate(endDate, -Math.min(i + step - 1, days - 1));
    let vol = 0;
    for (let d = from; d <= to; d = shiftDate(d, 1)) {
      (state.days[d]?.workouts || []).forEach((w) => {
        if (partOf(w.name) === part) vol += volumeOf(w, d);
      });
    }
    out.unshift({ date: to, from, days: Math.min(i + step, days) - i, value: Math.round(vol) });
  }
  return out;
}

// 부위별 주간 볼륨 목표 (kg). 안 정하면 0이라 비교하지 않는다.
function volGoal(part) {
  const g = state.profile.volGoals;
  return g && Object.hasOwn(g, part) ? Number(g[part]) || 0 : 0;
}

// 목표를 정할 때 참고할 최근 4주 평균. 100kg 단위로 다듬어야 고르기 편하다.
function avgWeekVolume(part) {
  const weeks = partVolumeBuckets(part, 28).filter((b) => b.days === 7);
  if (!weeks.length) return 0;
  const avg = weeks.reduce((s, b) => s + b.value, 0) / weeks.length;
  return Math.round(avg / 100) * 100;
}

function renderVolumeChart() {
  const card = $('#volCard');
  // 볼륨이 잡히는 부위만 (맨몸·유산소는 볼륨이 0이라 그릴 게 없다)
  const parts = PART_ORDER.filter((p) => partVolumeBuckets(p, 90).some((b) => b.value > 0));
  if (!parts.length) { card.hidden = true; return; }
  card.hidden = false;
  if (!parts.includes(volPart)) volPart = parts[0];
  $('#volPick').innerHTML = parts.map((p) =>
    `<option value="${p}"${p === volPart ? ' selected' : ''}>${p}</option>`).join('');
  renderVolGoalBox();

  const buckets = partVolumeBuckets(volPart);
  const total = buckets.reduce((s, b) => s + b.value, 0);
  const goal = volGoal(volPart);
  if (!total) {
    $('#volChart').innerHTML = `<p class="muted">이 기간에 ${volPart} 볼륨 기록이 없어요.</p>`;
    return;
  }
  const stepName = range <= 7 ? '하루' : '한 주';
  // 목표는 "주간" 기준이다. 7일을 볼 때는 막대가 하루씩이라 선을 그으면 안 되고(하루 목표가 아니다),
  // 합계가 곧 이번 주 볼륨이라 글로 견준다. 30·90일은 막대가 한 주씩이라 선이 그대로 맞는다.
  const weekly = range > 7;
  let goalText = '';
  if (goal && weekly) {
    const full = buckets.filter((b) => b.days === 7);
    const hit = full.filter((b) => b.value >= goal).length;
    goalText = ` · 주간 목표 ${goal.toLocaleString()} kg (${full.length}주 중 ${hit}주 달성)`;
  } else if (goal) {
    const left = goal - total;
    goalText = ` · 주간 목표 ${goal.toLocaleString()} kg (${Math.round(total / goal * 100)}%` +
      (left > 0 ? `, ${left.toLocaleString()} kg 남음)` : ', 달성)');
  }
  $('#volChart').innerHTML =
    `<p class="muted">${stepName}씩 · 최근 ${range}일 합계 ${total.toLocaleString()} kg${goalText}</p>` +
    barChart(buckets, { unit: 'kg', cls: 'v', goal: weekly ? goal : 0 });
}

// 목표 칸은 그래프와 따로 그린다. 같이 그리면 숫자를 치는 동안 칸이 갈려서 입력이 끊긴다.
function renderVolGoalBox() {
  const box = $('#volGoalBox');
  // 숫자를 치는 동안에만 건드리지 않는다. 버튼에 포커스가 있다고 건너뛰면
  // "평균으로"를 눌러도 칸에 값이 안 들어간 것처럼 보인다.
  if (box.querySelector('input') === document.activeElement) return;
  const avg = avgWeekVolume(volPart);
  box.innerHTML = `
    <label class="goal-cell">${volPart} 주간 목표
      <input type="number" inputmode="numeric" min="0" max="200000" step="100"
             value="${volGoal(volPart) || ''}" placeholder="${avg || '-'}" data-vol-goal="${volPart}">
    </label><span class="unit">kg</span>
    ${avg ? `<button class="link-btn" data-vol-goal-avg="${avg}">최근 4주 평균(${avg.toLocaleString()})으로</button>` : ''}`;
}

// 축 눈금용 짧은 수. 1500을 "2k"로 적으면 절반 눈금이 최댓값과 같아 보이므로 소수 한 자리를 남긴다.
function shortNum(v) {
  if (v < 1000) return String(v);
  const k = v / 1000;
  return (k < 10 ? k.toFixed(1).replace(/\.0$/, '') : Math.round(k)) + 'k';
}

// 값 하나짜리 막대그래프 (부위별 볼륨용). 색이 하나라 범례 없이 제목으로 구분한다.
function barChart(points, { unit, cls, goal = 0 }) {
  const W = 340, H = 150, L = 42, R = 8, T = 12, B = 22;
  const plotW = W - L - R, plotH = H - T - B;
  // 목표선도 축 안에 들어와야 보인다. 목표를 아직 한참 못 넘겼어도 선이 잘리면 안 된다.
  const top = Math.max(1, goal, ...points.map((p) => p.value));
  const step = plotW / points.length;
  const barW = Math.max(2, Math.min(28, step * 0.62));
  const y = (v) => T + plotH - (v / top) * plotH;
  const labelEvery = Math.ceil(points.length / 6);

  const grid = [0, 0.5, 1].map((f) => {
    const gy = T + plotH - f * plotH;
    const v = Math.round(top * f);
    return `<line x1="${L}" y1="${gy}" x2="${W - R}" y2="${gy}" class="grid"/>
            <text x="${L - 6}" y="${gy + 4}" class="axis" text-anchor="end">${shortNum(v)}</text>`;
  }).join('');

  const bars = points.map((p, i) => {
    const cx = L + step * i + step / 2;
    const h = T + plotH - y(p.value);
    const when = p.from && p.from !== p.date ? `${fmtDate(p.from)}~${fmtDate(p.date)}` : fmtDate(p.date);
    return `<g><title>${when} · ${p.value.toLocaleString()}${unit}</title>
      ${p.value ? `<path d="${barPath(cx - barW / 2, y(p.value), barW, h)}" class="${cls}-bar"/>` : ''}</g>
      ${i % labelEvery === 0 ? `<text x="${cx.toFixed(1)}" y="${H - 6}" class="axis" text-anchor="middle">${fmtDate(p.date)}</text>` : ''}`;
  }).join('');

  const goalLine = goal ? `<line x1="${L}" y1="${y(goal).toFixed(1)}" x2="${W - R}" y2="${y(goal).toFixed(1)}" class="goal-line"/>
    <text x="${W - R}" y="${(y(goal) - 4).toFixed(1)}" class="axis" text-anchor="end">목표</text>` : '';

  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img">${grid}${goalLine}${bars}</svg>`;
}

function renderWeekChart() {
  const data = weekData();
  const max = Math.max(1, ...data.flatMap((d) => [d.intake, d.burn]));
  const top = Math.ceil(max / 200) * 200;   // 200 단위로 올려 눈금을 깔끔하게
  const W = 340, H = 160, L = 36, R = 6, T = 10, B = 24;
  const plotW = W - L - R, plotH = H - T - B;
  const step = plotW / data.length;
  const barW = Math.max(1.5, Math.min(16, (step - Math.min(8, step * 0.25)) / 2));
  const labelEvery = Math.ceil(data.length / 7);
  const y = (v) => T + plotH - (v / top) * plotH;

  const grid = [0, 0.5, 1].map((f) => {
    const gy = T + plotH - f * plotH;
    return `<line x1="${L}" y1="${gy}" x2="${W - R}" y2="${gy}" class="grid"/>
            <text x="${L - 6}" y="${gy + 4}" class="axis" text-anchor="end">${Math.round(top * f)}</text>`;
  }).join('');

  const bars = data.map((d, i) => {
    const cx = L + step * i + step / 2;
    const x1 = cx - barW - 1, x2 = cx + 1;   // 두 막대 사이 2px 간격
    const label = fmtDate(d.date);
    return `
      <g>
        <title>${label} · 섭취 ${d.intake} kcal</title>
        ${d.intake ? `<path d="${barPath(x1, y(d.intake), barW, T + plotH - y(d.intake))}" class="bar-1"/>` : ''}
      </g>
      <g>
        <title>${label} · 소모 ${d.burn} kcal</title>
        ${d.burn ? `<path d="${barPath(x2, y(d.burn), barW, T + plotH - y(d.burn))}" class="bar-2"/>` : ''}
      </g>
      ${i % labelEvery === 0 ? `<text x="${cx}" y="${H - 8}" class="axis" text-anchor="middle">${label}</text>` : ''}`;
  }).join('');

  $('#weekChart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img"
    aria-label="최근 ${range}일 섭취와 소모 칼로리">${grid}${bars}</svg>`;
  $('#weekTitle').textContent = `최근 ${range}일`;

  const withWorkout = data.filter((d) => d.burn > 0).length;
  const avg = (key) => Math.round(data.reduce((s, d) => s + d[key], 0) / data.length);
  $('#weekTiles').innerHTML = `
    <div class="tile"><span class="muted">평균 섭취</span><strong>${avg('intake')}<small> kcal</small></strong></div>
    <div class="tile"><span class="muted">평균 소모</span><strong>${avg('burn')}<small> kcal</small></strong></div>
    <div class="tile"><span class="muted">운동한 날</span><strong>${withWorkout}<small> / ${range}일</small></strong></div>`;
}

// 기록 탭(통계·달력)은 안 보일 땐 그리지 않고 "다시 그려야 함"만 적어 둔다. 기록이 2년치 쌓이면 다시 그리기의 3/4가
// 여기였고, 운동 탭에서 세트를 체크할 때마다 안 보이는 통계를 다 다시 그렸다(휴대폰에서 탭 한 번에 0.3초 넘게).
// 체중·1RM 그래프 창이 열려 있으면 그것도 "보이는 것"이다(그 창의 그래프를 여기서 그린다).
let historyStale = false;
function historyShown() {
  return $('#history').classList.contains('active') || !$('#weightSheet').hidden || !$('#liftSheet').hidden;
}
function renderHistory() {
  if (!historyShown()) { historyStale = true; return; }
  historyStale = false;
  renderStreak();
  renderReport();
  renderWeekChart();
  renderBalance();
  renderWeightChart();
  renderLiftChart();
  renderVolumeChart();
  renderCalendar();
}

// ---------- 운동 달력 (기록 탭 맨 위) ----------
// 예전엔 달별로 접은 날짜 카드 목록이 통계 아래에 있었는데, 사용자가 "중간에 있고 조잡하다,
// 달력에 무슨 부위 했는지만 적고 누르면 그 날 운동이 깔끔하게 나오게"라고 해서 바꿨다.
let calMonth = null;     // 보고 있는 달 'YYYY-MM' (null이면 보고 있는 날짜의 달)
let calPick = null;      // 누른 날 (null이면 그 달에서 알아서 고른다)
let calSearchOpen = false;
const CAL_RESULTS = 60;  // 검색 결과는 이만큼만 (몇 년치가 다 걸려도 무겁지 않게)

// 그 날 한 부위, 세트가 많은 순. 부위를 모르는 운동('기타')은 다른 부위가 있으면 뺀다.
function dayParts(d) {
  const sets = new Map();
  for (const w of d?.workouts || []) {
    const p = partOf(w.name);
    sets.set(p, (sets.get(p) || 0) + Math.max(1, workSets(w).length));
  }
  const list = [...sets].sort((a, b) => b[1] - a[1] || PART_ORDER.indexOf(a[0]) - PART_ORDER.indexOf(b[0])).map(([p]) => p);
  return list.length > 1 ? list.filter((p) => p !== '기타') : list;
}
function partLabel(p) {
  return p === '기타' ? '운동' : p;
}
// 달력 칸: 그 달 1일이 든 주의 월요일부터, 말일이 든 주의 일요일까지
function calDates(month) {
  const out = [];
  for (let d = weekStart(`${month}-01`); d.slice(0, 7) <= month || out.length % 7; d = shiftDate(d, 1)) out.push(d);
  return out;
}
function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
// 따로 누른 날이 없으면: 보고 있는 날에 운동했으면 그 날, 아니면 그 달에서 그 날 전 마지막 운동한 날
function calSelected(month) {
  if (calPick && calPick.slice(0, 7) === month) return calPick;
  if (currentDate.slice(0, 7) === month && didWorkout(currentDate)) return currentDate;
  const limit = currentDate.slice(0, 7) === month ? currentDate : `${month}-31`;
  return Object.keys(state.days).filter((d) => d.slice(0, 7) === month && d <= limit && didWorkout(d)).sort().at(-1) || null;
}

function renderCalendar() {
  const month = calMonth ?? currentDate.slice(0, 7);
  const today = todayStr();
  const pick = calSelected(month);
  const [y, m] = month.split('-').map(Number);
  const worked = Object.keys(state.days).filter((d) => d.slice(0, 7) === month && didWorkout(d)).length;
  $('#calTop').innerHTML = `
    <button type="button" class="cal-nav" data-cal-nav="-1" aria-label="지난달">‹</button>
    <h3>${y}년 ${m}월</h3>
    <button type="button" class="cal-nav" data-cal-nav="1" aria-label="다음 달">›</button>
    <span class="cal-count">${worked ? `<b>${worked}</b>일 운동` : ''}</span>
    ${month !== today.slice(0, 7) ? '<button type="button" class="cal-today" data-cal-nav="0">이번 달</button>' : ''}
    <button type="button" class="cal-find ${calSearchOpen ? 'on' : ''}" data-cal-search aria-label="기록 검색" aria-expanded="${calSearchOpen}">${ic('search')}</button>`;
  $('#calGrid').innerHTML = WEEKDAYS.slice(1).concat(WEEKDAYS[0]).map((w) => `<span class="cal-wd">${w}</span>`).join('')
    + calDates(month).map((date) => {
      if (date.slice(0, 7) !== month) return '<span class="cal-blank"></span>';
      const d = state.days[date];
      const parts = dayParts(d);
      const cls = ['cal-day', parts.length && 'work', date === today && 'today', date === pick && 'pick', date > today && 'future'].filter(Boolean).join(' ');
      const shown = parts.slice(0, 2).map(partLabel);
      if (parts.length > 2) shown[1] += `+${parts.length - 2}`;
      const mark = parts.length ? shown.map((p) => `<span>${p}</span>`).join('')
        : (isEmptyDay(d) ? '' : '<i class="cal-dot" aria-hidden="true"></i>');
      const label = `${m}월 ${Number(date.slice(8))}일${parts.length ? ` ${parts.map(partLabel).join(', ')}` : ''}`;
      return `<button type="button" class="${cls}" data-cal="${date}" aria-label="${label}" aria-pressed="${date === pick}"><b>${Number(date.slice(8))}</b>${mark}</button>`;
    }).join('');
  $('#calDetail').innerHTML = pick ? calDetailHtml(pick)
    : `<p class="cal-empty">${worked ? '날짜를 누르면 그 날 한 운동이 나와요.' : '이 달엔 운동 기록이 없어요.'}</p>`;
  renderCalSearch();
}

// 누른 날의 운동: 한눈에 보는 숫자 4개 → 운동마다 이름·부위·세트 칩 → 메모·식단 한 줄 → 버튼
function calDetailHtml(date) {
  const d = state.days[date];
  const [, mm, dd] = date.split('-').map(Number);
  const title = `${mm}월 ${dd}일 ${WEEKDAYS[weekdayOf(date)]}요일`;
  const ws = d?.workouts || [];
  const into = currentDate === todayStr() ? '오늘' : fmtDate(currentDate);
  // 식단도 그 날 기록에 끼니별로 남긴다 (식단 탭의 "그대로 불러오기" 대신 여기서 불러온다 — 사용자)
  const meals = d?.meals || [];
  const mealHtml = meals.length ? `<div class="cal-meals">
      <div class="cal-meals-head"><b>식단</b><span>${dayIntake(d).toLocaleString()} kcal · 단백질 ${dayProtein(d)}g</span></div>
      ${MEAL_ORDER.map((type) => {
        const list = meals.filter((m) => m.type === type);
        if (!list.length) return '';
        const sub = list.reduce((n, m) => n + nonNeg(m.kcal), 0);
        return `<p class="cal-meal"><span class="cal-meal-type">${type}</span><span class="cal-meal-names">${list.map((m) => esc(m.name)).join(', ')}</span>${sub ? `<span class="cal-meal-kcal">${sub.toLocaleString()}</span>` : ''}</p>`;
      }).join('')}
    </div>` : '';
  const extra = [
    d?.note ? `<p class="cal-line"><span class="note-tag">메모</span> ${esc(d.note)}</p>` : '',
    mealHtml,
    bodyText(d) || d?.bodyPhotos?.length ? `<p class="cal-line muted">${[bodyText(d), d?.bodyPhotos?.length ? `눈바디 사진 ${d.bodyPhotos.length}장` : ''].filter(Boolean).join(' · ')}</p>` : '',
  ].join('');
  const mealBtn = meals.length && date !== currentDate ? `<button type="button" data-copy-meals="${date}">↩ ${into} 식단으로 불러오기</button>` : '';
  if (!ws.length) {
    return `<div class="cal-dhead"><h4>${title}</h4></div>
      <p class="cal-empty">${isRestDay(date) ? '쉬는 날' : '운동 기록이 없어요'}</p>${extra}
      <div class="cal-actions">${mealBtn}<button type="button" data-goto="${date}">이 날 열기</button></div>`;
  }
  const sets = ws.reduce((n, w) => n + countedSets(w).length, 0);
  const vol = ws.reduce((n, w) => n + volumeOf(w, date), 0);
  const min = Number(d.sessionMin) > 0 ? Math.round(d.sessionMin) : ws.reduce((n, w) => n + minutesOf(w), 0);
  const burn = dayBurn(date);
  const stat = (v, unit, label) => `<div><strong>${v}<small>${unit}</small></strong><span>${label}</span></div>`;
  const runs = ssRuns(ws).map((run) => {
    const body = run.map((w) => calExHtml(w, date)).join('');
    return run.length > 1 ? `<div class="cal-ss"><span class="cal-ss-tag">슈퍼세트</span>${body}</div>` : body;
  }).join('');
  return `<div class="cal-dhead"><h4>${title}</h4>${d.split ? `<span class="cal-split">${esc(d.split)}</span>` : ''}</div>
    <div class="cal-stats">
      ${stat(ws.length, '종목', '운동')}${stat(sets, '세트', '본 세트')}
      ${stat(vol >= 10000 ? (vol / 1000).toFixed(1) : vol.toLocaleString(), vol >= 10000 ? 't' : 'kg', '볼륨')}
      ${stat(min, '분', burn ? `${burn}kcal` : '시간')}
    </div>
    <div class="cal-exs">${runs}</div>${extra}
    <div class="cal-actions">
      ${date !== currentDate ? `<button type="button" data-copy-day="${date}">↩ ${into} 운동으로 불러오기</button>` : ''}
      ${mealBtn}
      <button type="button" data-share-day="${date}">${ic('share')}오운완 카드</button>
      <button type="button" data-move-day="${date}">다른 날로 옮기기</button>
      <button type="button" data-goto="${date}">이 날 열기</button>
    </div>`;
}
// 한 세트씩 칩으로 ("60kg×10", "W 40×10", "80×5 ↘ 60×8").
// 달력의 그 날 보기와 운동 상세의 기록 표가 같이 쓴다 — 칩이 몇 개인지 세는 쪽이 있어 목록을 돌린다.
function setChipList(w) {
  const counted = new Set(countedSets(w));
  const anyDone = w.sets.some((s) => s.done);
  const one = (s, kg) => {
    const r = Number(s.reps) || 0;
    const wt = Number(s.weight) || 0;
    return wt ? `${wt}${kg ? 'kg' : ''}×${r}` : `${r}회`;
  };
  let first = true;
  const cardio = cardioMode(w);
  return w.sets.filter((s) => (cardio ? nonNeg(s.min) || nonNeg(s.km) : Number(s.weight) || Number(s.reps))).map((s) => {
    const text = cardio ? cardioText(s) : [one(s, first), ...dropsOf(s).map((x) => one(x, false))].join(' ↘ ');
    first = false;
    // 완료 체크를 쓰는 날, 체크 안 한 세트는 안 한 세트라 흐리게
    const skip = !s.warmup && anyDone && !counted.has(s);
    return `<span class="cal-set${s.warmup ? ' wu' : ''}${skip ? ' skip' : ''}">${s.warmup ? '<em>W</em>' : ''}${text}</span>`;
  });
}

function calExHtml(w, date) {
  const cardio = cardioMode(w);
  const chips = setChipList(w).join('');
  const pr = exBest(w.name, date).prId === w.id ? '<span class="cal-pr" title="신기록">PR</span>' : '';
  const vol = volumeOf(w, date);
  const n = countedSets(w).length;
  const sum = cardio ? cardioSummary(w)
    : [n ? `${n}세트` : '', vol ? `${vol.toLocaleString()}kg` : '', !chips && Number(w.minutes) > 0 ? `${w.minutes}분` : ''].filter(Boolean).join(' · ');
  return `<div class="cal-ex">
    <div class="cal-ex-head">
      <button type="button" class="cal-ex-name" data-ex-detail="${esc(w.name)}">${esc(w.name)}</button>${pr}
      <span class="cal-tag">${partLabel(partOf(w.name))}</span>
      <span class="cal-ex-sum">${sum}</span>
    </div>
    ${chips ? `<div class="cal-sets">${chips}</div>` : ''}
    ${w.note ? `<p class="cal-note"><span class="note-tag">메모</span> ${esc(w.note)}</p>` : ''}
  </div>`;
}

// 하루에 들어있는 모든 글자 (검색용)
function dayText(d) {
  return [d.split ?? '', ...d.workouts.flatMap((w) => [w.name, w.note ?? '']), ...d.meals.map((m) => m.name), d.note ?? '']
    .join(' ').toLowerCase();
}

// 검색: 달력 머리의 🔍로 연다. 결과를 누르면 달력이 그 날로 간다.
function renderCalSearch() {
  const q = $('#historySearch').value.trim().toLowerCase();
  $('#calSearch').hidden = !(calSearchOpen || q);
  if (!q) {
    $('#historyList').innerHTML = '';
    return;
  }
  const dates = Object.keys(state.days)
    .filter((d) => !isEmptyDay(state.days[d]) && dayText(state.days[d]).includes(q))
    .sort().reverse();
  if (!dates.length) {
    $('#historyList').innerHTML = '<p class="cal-empty">검색 결과가 없어요.</p>';
    return;
  }
  $('#historyList').innerHTML = dates.slice(0, CAL_RESULTS).map((date) => {
    const d = state.days[date];
    const parts = dayParts(d).map(partLabel).join('·');
    const what = d.workouts.length ? d.workouts.map((w) => esc(w.name)).join(', ')
      : (d.meals.length ? '식단 · ' + d.meals.map((x) => esc(x.name)).join(', ') : `메모 · ${esc(d.note || '')}`);
    return `<button type="button" class="history-day" data-cal-go="${date}">
      <span class="hd-date">${date.slice(2).replace(/-/g, '.')} <small>${WEEKDAYS[weekdayOf(date)]}</small></span>
      <span class="hd-what">${parts ? `<b>${parts}</b> ` : ''}${what}</span>
    </button>`;
  }).join('') + (dates.length > CAL_RESULTS ? `<p class="cal-empty">최근 ${CAL_RESULTS}일만 보여요 (모두 ${dates.length}일). 더 좁혀 검색해 보세요.</p>` : '');
}

// 폼은 세트별 표가 기본이다(세트마다 무게를 바꾸는 사람이 많다). "모든 세트 같게"(formUniform)는
// 표 아래 작은 링크로 켜는 보조 방식이고, 켜면 예전처럼 중량·횟수 한 칸씩을 쓴다.
let perSet = defaultPerSet();
let formUniform = false;
let restTouched = false;       // 폼의 휴식을 직접 골랐으면 운동 이름을 바꿔도 그대로
let perSetTouched = false;     // 표를 직접 만졌으면 운동 이름을 바꿔도 덮어쓰지 않는다
// 폼에서 슈퍼세트로 같이 넣을 운동들 [{ name, sets: [{weight, reps, drops?}], touched }].
// 사용자는 슈퍼세트를 처음부터 번갈아 하므로 하나씩 넣고 나중에 묶는 것보다 한 번에 넣는 게 순서에 맞다.
let partners = [];
function defaultPerSet(n = 3, weight = null, reps = 10) {
  return Array.from({ length: Math.max(1, Math.min(20, n)) }, () => ({ weight, reps }));
}
// 운동 폼의 세트 표 한 벌 (첫 운동·슈퍼세트 칸이 같이 쓴다). a = 데이터 속성 이름들과 번호 앞머리.
//  세트 번호 = 워밍업 전환, ↘ = 그 세트에 드롭 한 줄 (드롭세트: 한 세트에 무게·횟수 여러 개)
// 유산소 운동 카드의 세트 표: 시간(분)·거리(km)
function cardioTableHtml(w) {
  return `<div class="set-table cardio">
      <div class="set-row head"><span>세트</span><span>시간(분)</span><span>거리(km)</span><span></span></div>
      ${w.sets.map((s, i) => `<div class="set-row ${s.done ? 'done' : ''}">
        <button class="set-no ${s.warmup ? 'warm' : ''}" data-toggle="${w.id}:${i}" title="완료 표시">${s.warmup ? 'W' : setNo(w, i)}${s.done ? ' ✓' : ''}</button>
        <span class="stepper">
          <button data-step="${w.id}:${i}:min:-1" aria-label="시간 줄이기">−</button>
          <input type="number" inputmode="decimal" min="0" step="1" value="${s.min ?? ''}" placeholder="분" data-edit="${w.id}:${i}:min" aria-label="시간(분)">
          <button data-step="${w.id}:${i}:min:1" aria-label="시간 늘리기">+</button>
        </span>
        <span class="stepper">
          <button data-step="${w.id}:${i}:km:-1" aria-label="거리 줄이기">−</button>
          <input type="number" inputmode="decimal" min="0" step="0.1" value="${s.km ?? ''}" placeholder="km" data-edit="${w.id}:${i}:km" aria-label="거리(km)">
          <button data-step="${w.id}:${i}:km:1" aria-label="거리 늘리기">+</button>
        </span>
        <button class="del" data-del-set="${w.id}:${i}" aria-label="세트 삭제">✕</button>
      </div>`).join('')}
    </div>`;
}
// 운동 폼의 유산소 표 한 벌: 시간·거리 (드롭은 없다)
function cardioRowsHtml(rows, a) {
  const no = (i) => rows.slice(0, i + 1).filter((x) => !x.warmup).length;
  return rows.map((s, i) => `
    <div class="perset-row cardio">
      <button type="button" class="perset-no ${s.warmup ? 'warm' : ''}" data-${a.w}="${a.key}${i}" aria-pressed="${!!s.warmup}" title="누르면 워밍업 ↔ 본 세트">${s.warmup ? '워밍업' : `${no(i)}세트`}</button>
      <label><input type="number" inputmode="decimal" min="0" step="1" placeholder="시간" value="${s.min ?? ''}" data-${a.v}="${a.key}${i}:min" aria-label="${a.label}${i + 1}세트 시간(분)"><span>분</span></label>
      <label><input type="number" inputmode="decimal" min="0" step="0.1" placeholder="거리" value="${s.km ?? ''}" data-${a.v}="${a.key}${i}:km" aria-label="${a.label}${i + 1}세트 거리(km)"><span>km</span></label>
      <span aria-hidden="true"></span>
    </div>`).join('');
}
function setRowsHtml(rows, a) {
  if (rows.some(isCardioSet)) return cardioRowsHtml(rows, a);
  const no = (i) => rows.slice(0, i + 1).filter((x) => !x.warmup).length;
  // 보조 기구는 적는 무게가 "핀 무게"다. 빈칸(0)은 보조 없이 = 맨몸.
  const ph = isAssistLoad(a.name ?? '') ? '보조' : '맨몸';
  return rows.map((s, i) => `
    <div class="perset-row">
      <button type="button" class="perset-no ${s.warmup ? 'warm' : ''}" data-${a.w}="${a.key}${i}" aria-pressed="${!!s.warmup}" title="누르면 워밍업 ↔ 본 세트">${s.warmup ? '워밍업' : `${no(i)}세트`}</button>
      <label><input type="number" inputmode="decimal" min="0" step="0.5" placeholder="${ph}" value="${s.weight ?? ''}" data-${a.v}="${a.key}${i}:weight" aria-label="${a.label}${i + 1}세트 중량"><span>kg</span></label>
      <label><input type="number" inputmode="numeric" min="0" value="${s.reps ?? ''}" data-${a.v}="${a.key}${i}:reps" aria-label="${a.label}${i + 1}세트 횟수"><span>회</span></label>
      <button type="button" class="perset-drop" data-${a.d}="${a.key}${i}" title="드롭세트: 무게를 내려 이어 한 것을 이 세트에 붙여요" aria-label="${a.label}${i + 1}세트에 드롭 추가">↘</button>
    </div>${dropsOf(s).map((d, k) => `
    <div class="perset-row drop">
      <span class="drop-mark" aria-hidden="true">↘</span>
      <label><input type="number" inputmode="decimal" min="0" step="0.5" placeholder="${ph}" value="${d.weight ?? ''}" data-${a.dv}="${a.key}${i}:${k}:weight" aria-label="${a.label}${i + 1}세트 ${k + 1}번째 드롭 중량"><span>kg</span></label>
      <label><input type="number" inputmode="numeric" min="0" value="${d.reps ?? ''}" data-${a.dv}="${a.key}${i}:${k}:reps" aria-label="${a.label}${i + 1}세트 ${k + 1}번째 드롭 횟수"><span>회</span></label>
      <button type="button" class="del" data-${a.dx}="${a.key}${i}:${k}" aria-label="드롭 빼기">✕</button>
    </div>`).join('')}`).join('');
}
// 폼 표의 드롭: 더하기(직전 무게의 80%) · 빼기 · 값 고치기
function formDropAdd(row, name = '') {
  row.drops = [...dropsOf(row), nextDrop(segsOf(row).at(-1), name)];
}
function formDropDel(row, k) {
  const drops = dropsOf(row);
  drops.splice(k, 1);
  if (drops.length) row.drops = drops;
  else delete row.drops;
}
function formDropSet(row, k, field, v) {
  const d = dropsOf(row)[k];
  if (!d || (field !== 'weight' && field !== 'reps')) return;
  d[field] = v === '' ? (field === 'reps' ? 0 : null) : nonNeg(v);
}

function renderPerSet() {
  // 유산소 표(시간·거리)는 "모든 세트 같게"·워밍업 자동이 뜻이 없다
  const cardio = perSet.some(isCardioSet);
  $('#perSetToggle').hidden = cardio;
  $('#warmupAuto').hidden = cardio;
  $('#workoutForm').classList.toggle('uniform', formUniform);
  $('#perSetToggle').textContent = formUniform ? '세트마다 다르게 적기' : '모든 세트 같게';
  $('#perSetBox').hidden = formUniform;
  if (formUniform) return;
  // 치는 중엔 다시 그리지 않는다 — 입력칸만 (세트 번호 버튼까지 막으면 눌러도 안 바뀐 것처럼 보인다)
  if (document.activeElement?.matches?.('#perSetBox input')) return;
  // 세트 번호(워밍업)·↘(드롭세트) 설명은 화면에 적지 않고 도움말에 모아 둔다
  $('#perSetBox').innerHTML = setRowsHtml(perSet, { key: '', w: 'psw', v: 'ps', d: 'psd', dv: 'psdv', dx: 'psdx', label: '', name: $('#exName').value.trim() });
}
// 세트 칸에 적힌 수. 지우는 중(빈칸·0)이면 0 — 이때는 표를 건드리지 않는다.
// (예전엔 빈칸을 1세트로 봐서, 4를 지우고 3을 치면 2~4세트가 날아가고 1세트 값으로 다시 채워졌다)
function setCountInput() {
  const v = Number($('#exSets').value);
  return Number.isInteger(v) && v >= 1 ? Math.min(20, v) : 0;
}
// 세트 수가 바뀌면 표도 늘리고 줄인다. 줄일 때 빠진 세트는 perSetSpare에 두었다가 다시 늘리면 그대로 돌려준다
// (사용자: "4로 적다가 3으로 줄이면 처음부터 다시 적어야 해서 귀찮다"). 그 밖에 늘리면 마지막 세트를 따른다.
let perSetSpare = [];
function growSets(sets, spare, n) {
  while (sets.length > n) spare.push(sets.pop());
  while (sets.length < n) {
    if (spare.length) { sets.push(spare.pop()); continue; }
    const { done, warmup, ...last } = copySet(sets.at(-1) ?? { weight: null, reps: 10 });   // 늘린 세트는 본 세트로
    sets.push(last);
  }
}
function resizePerSet() {
  if (formUniform) return;
  const n = setCountInput();
  if (!n) return;
  growSets(perSet, perSetSpare, n);
  renderPerSet();
}
// ---------- 폼: 슈퍼세트로 같이 추가 ----------
function partnerSets(name, n) {
  return name && lastRecord(name)
    ? setsLikeLast(name, n, null, { progress: true }).map(({ done, ...x }) => x)
    : defaultPerSet(n);
}
function partnerHint(name) {
  const last = name ? lastRecord(name) : null;
  if (!last) return name ? '처음 하는 운동이에요.' : '';
  const tip = overloadTip(name);
  return `↩ 지난번 ${fmtDate(last.date)}: ${esc(setsText(last.workout))}${tip ? `<br><span class="tip">${overloadText(tip)}</span>` : ''}`;
}
function partnerRowsHtml(p, k) {
  return setRowsHtml(p.sets, { key: `${k}:`, w: 'ppw', v: 'pps', d: 'ppd', dv: 'ppdv', dx: 'ppdx', label: `${k + 2}번째 운동 `, name: p.name });
}
function renderPartners() {
  $('#ssBox').innerHTML = partners.map((p, k) => `
    <div class="ss-partner">
      <div class="ss-partner-head"><span>슈퍼세트 ${k + 2}번째 운동</span>
        <button type="button" class="del" data-pdel="${k}" aria-label="이 운동 빼기">✕</button></div>
      <div class="ex-name-row">
        <input list="exSuggestions" placeholder="운동 종류 (예: 바벨로우)" autocomplete="off" value="${esc(p.name)}" data-pn="${k}">
        <button type="button" class="ex-pick-btn" data-ex-pick="${k}" aria-label="목록에서 운동 고르기">${ic('list')}목록</button>
      </div>
      <div class="perset" id="ssRows${k}">${partnerRowsHtml(p, k)}</div>
      <p class="hint" id="ssHint${k}">${partnerHint(p.name)}</p>
    </div>`).join('');
  $('#ssAdd').innerHTML = partners.length ? '+ 하나 더 (번갈아 할 운동)' : `${ic('link')}슈퍼세트로 같이 추가`;
}
function formSetCount() {
  return setCountInput() || perSet.length || 1;
}
function addPartner(name = '') {
  partners.push({ name, sets: partnerSets(name, formSetCount()), touched: false });
  renderPartners();
  $(`[data-pn="${partners.length - 1}"]`)?.focus();
}
// 세트 수는 위 칸 하나로 같이 정한다 (보통 같은 세트 수로 번갈아 하니까)
function resizePartners() {
  const n = setCountInput();
  if (!n) return;
  partners.forEach((p) => growSets(p.sets, (p.spare ??= []), n));
  renderPartners();
}
// 지난번에 이 운동을 슈퍼세트로 했으면 같이 했던 운동들
function lastPartners(name) {
  const last = name ? lastRecord(name) : null;
  if (!last) return [];
  const list = state.days[last.date].workouts;
  const run = ssRunOf(last.workout, list);
  return run.length > 1 ? run.filter((w) => w !== last.workout).map((w) => w.name) : [];
}

function perSetFromCommon() {
  const weight = $('#exWeight').value ? nonNeg($('#exWeight').value) : null;
  return defaultPerSet(Number($('#exSets').value) || 1, weight, nonNeg($('#exReps').value));
}

// 운동 폼의 부위 버튼. 아무것도 안 눌렀으면 이름으로 짐작한 부위가 눌린 것처럼 보이고,
// 직접 누르면 그 부위를 기억해 둔다(저장은 운동을 넣을 때).
function renderPartPick() {
  const name = $('#exName').value.trim();
  const cur = partPick ?? (name ? partOf(name) : null);
  $('#partPick').innerHTML = PICK_PARTS.map((p) =>
    `<button type="button" class="part-chip ${p === cur ? 'on' : ''}" data-part-pick="${p}">${p}</button>`).join('');
}

function updateExHint() {
  const name = $('#exName').value.trim();
  renderPartPick();
  const last = name ? lastRecord(name) : null;
  const tip = name ? overloadTip(name) : null;
  // 다른 이름(사레레, 렛풀다운…)으로 적었으면 어느 운동으로 묶이는지 한 줄 (적은 이름은 그대로 둔다)
  const canon = name ? exCanon(name) : null;
  const same = canon && exKey(canon) !== exKey(name) ? `<span class="muted">= ${esc(canon)}</span><br>` : '';
  $('#exHint').innerHTML = same + (name ? bwHintText(name) : '') + (last
    // "지난번" 줄이 곧 그 운동의 과거다 — 누르면 운동 상세(전체 기록·최고·1RM 그래프)가 열린다.
    // 이름 칸은 글자를 치는 곳이라 누르는 걸 가로챌 수 없어서, 화면에 버튼을 더 얹지 않고 이 줄을 쓴다.
    ? `<button type="button" class="hint-log" data-ex-log="${esc(name)}"><span>↩ 지난번 ${fmtDate(last.date)}: ${esc(setsText(last.workout))}</span><em>기록 ›</em></button>` +
      (last.workout.note ? `<br><span class="note-tag">메모</span> ${esc(last.workout.note)}` : '') +
      (tip ? `<br><span class="tip">${overloadText(tip)}</span>` : '') +
      (plateauFor(name, tip) ? `<br><span class="tip stall">${plateauText(plateauFor(name, tip))}</span>` : '')
    : (name ? '처음 하는 운동이에요.' : ''));
  const was = lastPartners(name).filter((n) => !partners.some((p) => metKey(p.name) === metKey(n)));
  if (was.length) {
    $('#exHint').insertAdjacentHTML('beforeend', `<br><span class="tip">지난번엔 ${esc(was.join(' · '))}와(과) 슈퍼세트</span>
      <button type="button" class="link-btn ss-suggest" data-ss-suggest="${esc(was.join('\n'))}">같이 추가</button>`);
  }
  // 지난번 세트 모양대로 표를 채운다 (다 채웠으면 한 단위씩 올려서). 직접 만진 표는 그대로.
  if (!restTouched && document.activeElement !== $('#exRest')) $('#exRest').innerHTML = restOptions(restFor(name));
  renderRestFab();                 // 폼의 운동이 바뀌면 ⏱ 버튼의 시간도 바뀐다 (사용자 요구)
  // 유산소면(부위 버튼으로 고른 것 포함) 표가 시간·거리로 — "모든 세트 같게"는 쓰지 않는다
  const cardio = (partPick ?? (name ? partOf(name) : null)) === '유산소';
  if (cardio && formUniform && !perSetTouched) formUniform = false;
  if (!perSetTouched && !formUniform) {
    perSetSpare = [];
    perSet = cardio
      ? (last && cardioMode(last.workout) ? last.workout.sets.map(cardioRow) : [cardioRow()])
      : last
      ? setsLikeLast(name, 0, null, { progress: true }).map(({ done, ...x }) => x)
      : defaultPerSet(Number($('#exSets').value) || 3);
    $('#exSets').value = perSet.length;
    if (last) $('#exHint').insertAdjacentHTML('beforeend', '<br>지난번 세트대로 채웠어요.');
    renderPerSet();
  }
  // "모든 세트 같게"일 땐 올릴 중량을 한 칸에 미리 채워 준다 (직접 적은 값은 건드리지 않는다)
  if (formUniform) {
    if (tip?.kind === 'weight' && !$('#exWeight').value) $('#exWeight').value = tip.to;
    if (tip?.kind === 'reps' && last) $('#exReps').value = tip.to;
  }
}

// ---------- 루틴 ----------
// 루틴은 "무슨 운동을 몇 세트 몇 회" 까지만 담는다. 중량은 저장하지 않고 불러올 때
// 그 운동의 최근 기록에서 가져온다. 안 그러면 석 달 전 무게가 그대로 따라온다.
function routineFrom(workouts) {
  // 슈퍼세트 묶음은 루틴 안에서만 통하는 번호로 (날짜마다 다른 표시를 그대로 옮기면 의미가 없다)
  const runIdx = new Map(ssRuns(workouts).flatMap((r, k) => (r.length > 1 ? r.map((w) => [w, k + 1]) : [])));
  return workouts.map((w) => ({
    name: w.name,
    ...(runIdx.has(w) ? { ss: runIdx.get(w) } : {}),
    sets: w.sets.length,
    // 세트마다 횟수가 다르면(12·10·8) 그 모양을, 같으면 숫자 하나 — 예전 루틴과도 맞는다
    // 유산소는 횟수가 없다 (지난번 시간·거리를 따른다)
    ...(cardioMode(w) ? {} : { reps: new Set(w.sets.map((x) => Number(x.reps) || 0)).size > 1 ? w.sets.map((x) => Number(x.reps) || 0) : (Number(w.sets[0]?.reps) || 10) }),
    minutes: w.minutes ?? null,
  }));
}
// 오늘 한 부위로 이름을 지어 준다 (예: "가슴·어깨 날")
function suggestRoutineName(workouts) {
  const counts = new Map();
  workouts.forEach((w) => {
    const p = partOf(w.name);
    counts.set(p, (counts.get(p) || 0) + w.sets.length);
  });
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([p]) => p);
  return top.length ? `${top.join('·')} 날` : '내 루틴';
}

// 루틴 표는 사용자가 적은 이름(루틴·분할 이름)이 곧 키다. 그냥 routines[이름]으로 꺼내면 "constructor"·"toString" 같은
// 이름이 Object의 함수를 꺼내 와서 .slice·.map에서 터지고(분할 카드가 throw하면 render()가 중간에 멈춘다),
// "__proto__"로 저장하면 키가 아니라 프로토타입이 바뀌어 루틴이 조용히 사라진다.
function routineOf(name) {
  const r = state.profile.routines;
  if (!r || typeof r !== 'object' || typeof name !== 'string' || !Object.hasOwn(r, name)) return null;
  return Array.isArray(r[name]) ? r[name] : null;
}
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);   // 저장 키로 못 쓰는 이름

function saveRoutine() {
  const workouts = day().workouts;
  if (!workouts.length) return;
  const name = prompt('루틴 이름을 정해 주세요.', suggestRoutineName(workouts));
  if (!name?.trim()) return;
  const key = name.trim();
  if (BAD_KEYS.has(key)) { alert(`'${key}'는 루틴 이름으로 쓸 수 없어요. 다른 이름으로 정해 주세요.`); return; }
  if (routineOf(key) && !confirm(`'${key}' 루틴이 이미 있어요. 지금 운동으로 바꿀까요?`)) return;
  (state.profile.routines ??= {})[key] = routineFrom(workouts);
  save();
  render();
  alert(`'${key}' 루틴을 저장했어요. 다음엔 한 번에 불러올 수 있어요.`);
}

function loadRoutineByName(key) {
  const items = routineOf(key);
  if (!items || !confirm(`'${key}' 루틴 ${items.length}종을 불러올까요?\n중량은 그 운동의 최근 기록으로 채워요.`)) return;
  day().plan = key;                                    // 불러온 루틴이 곧 오늘의 계획
  pushRoutine(items);                                  // 무게는 최근 기록에서 세트마다
  save();
  render();
}

// ---------- 오늘의 계획 ----------
// 루틴을 "오늘 할 것"으로 걸어두면, 기록하면서 뭘 했고 뭐가 남았는지 보인다.
// 루틴 이름만 날짜에 적어두고(day.plan), 남은 것은 그때그때 기록과 견줘서 계산한다.
function planItems(date = currentDate) {
  const d = state.days[date];
  const items = routineOf(d?.plan);
  if (!items) return null;
  const doneNames = new Set((d.workouts || []).map((w) => metKey(w.name)));
  return items.map((it) => {
    const w = (d.workouts || []).find((x) => metKey(x.name) === metKey(it.name));
    return {
      name: it.name,
      target: it.sets,
      done: w ? w.sets.filter((x) => x.done).length : 0,
      added: !!w,
      hit: w ? w.sets.filter((x) => x.done).length >= it.sets : false,
      inList: doneNames.has(metKey(it.name)),
    };
  });
}

// ---------- 오늘의 운동 (분할) ----------
// 루틴은 보통 정해져 있다(3분할이면 가슴 → 등 → 하체 → 가슴 …). 분할과 쉬는 요일을 정해 두면
// "오늘은 하체 차례, 지난번 하체 날엔 이걸 했다"를 운동 전에 보여주고 한 번에 꺼내 온다.
// 순서는 날짜가 아니라 **분할을 적은 운동한 날**을 따라 넘어간다(빠진 날이 있어도 밀리지 않게).
const SPLIT_PRESETS = {
  2: ['상체', '하체'],
  3: ['가슴·삼두', '등·이두', '하체·어깨'],
  4: ['가슴', '등', '하체', '어깨·팔'],
  5: ['가슴', '등', '하체', '어깨', '팔'],
  6: ['가슴', '등', '하체', '어깨', '팔', '전신'],
};
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
let splitEdit = null;       // 분할 설정 중이면 { n, days, rest } (저장 전 임시)
let splitPickOpen = false;  // 오늘 분할을 바꾸려고 고르는 중
let restAnyway = '';        // 쉬는 날인데 "그래도 운동"을 누른 날짜

function splitCfg() {
  const s = state.profile.split;
  return s && Array.isArray(s.days) && s.days.filter(Boolean).length ? s : null;
}
function weekdayOf(date) {
  return new Date(date + 'T00:00:00').getDay();
}
function isRestDay(date = currentDate) {
  const rest = splitCfg()?.rest;
  return Array.isArray(rest) && rest.includes(weekdayOf(date));
}
// 분할을 적고 운동한 가장 최근 날 (보고 있는 날 전까지)
function lastSplitDay(before = currentDate) {
  const days = splitCfg()?.days || [];
  const date = Object.keys(state.days).filter((d) => d < before).sort().reverse()
    .find((d) => days.includes(state.days[d].split) && state.days[d].workouts.length);
  return date ? { date, split: state.days[date].split } : null;
}
function nextSplit(before = currentDate) {
  const days = splitCfg()?.days || [];
  const last = lastSplitDay(before);
  return last ? days[(days.indexOf(last.split) + 1) % days.length] : days[0];
}
// 오늘 할 분할: 골라 뒀으면 그것, 아니면 순서상 차례
function todaySplit() {
  return day().split || nextSplit();
}
// 그 분할을 마지막으로 한 날의 운동
function lastSessionOf(label, before = currentDate) {
  const date = Object.keys(state.days).filter((d) => d < before).sort().reverse()
    .find((d) => state.days[d].split === label && state.days[d].workouts.length);
  return date ? { date, workouts: state.days[date].workouts } : null;
}
// 이번 주(월~일) 한눈에: 지난 날은 한 것, 오늘부터는 순서대로 예상 (쉬는 요일은 건너뛴다)
// 주간 띠는 칸이 좁아서(375px에 7칸) 첫 부위만: "가슴·삼두" → "가슴"
function splitShort(label) { return String(label || '').split(/[·・\/,+&\s]+/).filter(Boolean)[0] || ''; }
function splitWeek() {
  const cfg = splitCfg();
  const start = weekStart(currentDate);
  let cursor = null;
  return Array.from({ length: 7 }, (_, i) => {
    const date = shiftDate(start, i);
    const d = state.days[date];
    const did = d?.workouts?.length > 0;
    if (date < currentDate) return { date, kind: did ? 'done' : (isRestDay(date) ? 'rest' : 'skip'), label: did ? (d.split || '운동') : (isRestDay(date) ? '휴식' : '') };
    if (date === currentDate) {
      cursor = todaySplit();
      if (!did && !d?.split && isRestDay(date) && restAnyway !== date) return { date, kind: 'rest today', label: '휴식' };
      const label = did ? (d.split || '운동') : cursor;
      cursor = cfg.days[(cfg.days.indexOf(label) + 1) % cfg.days.length] ?? cursor;
      return { date, kind: did ? 'done today' : 'today', label };
    }
    if (isRestDay(date)) return { date, kind: 'rest', label: '휴식' };
    const label = cursor ?? nextSplit();
    cursor = cfg.days[(cfg.days.indexOf(label) + 1) % cfg.days.length];
    return { date, kind: 'next', label };
  });
}
// 지난번 그 분할 날의 운동을 그대로 꺼내 온다: 순서·세트 모양·워밍업·드롭·슈퍼세트 묶음까지,
// 무게는 운동마다 최근 기록에서(다 채웠으면 한 단위 올려서 — 폼과 같은 규칙)
function startFromLast(label) {
  const last = lastSessionOf(label);
  day().split = label;
  if (last) {
    const ss = ssRemap();
    last.workouts.forEach((w) => day().workouts.push({
      id: uid(), name: w.name, minutes: null,
      ...(w.ss ? { ss: ss(w.ss) } : {}),
      sets: setsLikeLast(w.name, w.sets.length, null, { progress: true }),
    }));
  }
}

// 루틴을 오늘 운동으로 (분할 카드의 "○○ 루틴으로 시작" · 첫 실행에서 고른 초보 프로그램)
function pushRoutine(items) {
  const ss = ssRemap();
  items.forEach((it) => day().workouts.push({
    id: uid(), name: it.name, minutes: it.minutes ?? null,
    ...(it.ss ? { ss: ss(String(it.ss)) } : {}),
    sets: setsLikeLast(it.name, it.sets, it.reps),   // 무게는 최근 기록에서 (처음이면 빈칸)
  }));
}
function startFromRoutine(label) {
  const items = routineOf(label);
  if (!items?.length) return false;
  day().split = label;
  day().plan = label;            // 루틴이 곧 오늘의 계획 (했음/남음이 보인다)
  pushRoutine(items);
  return true;
}

// ---------- 첫 실행 안내 + 초보 프로그램 ----------
// 빈 앱에서 한 번: 목표 → 내 정보(선택) → 운동 방식. 프로그램을 고르면 분할(쉬는 요일 포함)과 날마다의 루틴이 들어가서
// 첫날부터 "오늘은 ○○ 차례"에 운동 목록이 뜬다. 무게는 비워 두고(처음이라 모른다), 다음번부터 지난 기록을 따른다.
const STARTER_PROGRAMS = [
  { key: 'full', name: '전신 2가지 번갈아', week: '주 3회 · 월·수·금', rest: [0, 2, 4, 6], days: {
    '전신 A': [['스쿼트', 3, 8], ['벤치프레스', 3, 8], ['바벨로우', 3, 10], ['사이드레터럴레이즈', 3, 12], ['크런치', 3, 15]],
    '전신 B': [['루마니안데드리프트', 3, 8], ['오버헤드프레스', 3, 8], ['랫풀다운', 3, 10], ['레그프레스', 3, 12], ['케이블푸시다운', 3, 12]],
  } },
  { key: 'ul', name: '상체·하체', week: '주 4회 · 월·화·목·금', rest: [0, 3, 6], days: {
    '상체': [['벤치프레스', 4, 8], ['바벨로우', 4, 8], ['오버헤드프레스', 3, 10], ['랫풀다운', 3, 10], ['바벨컬', 3, 12], ['케이블푸시다운', 3, 12]],
    '하체': [['스쿼트', 4, 8], ['루마니안데드리프트', 3, 10], ['레그프레스', 3, 12], ['레그컬', 3, 12], ['카프레이즈', 3, 15], ['크런치', 3, 15]],
  } },
  { key: 'split3', name: '3분할', week: '주 5~6회 · 일요일 휴식', rest: [0], days: {
    '가슴·삼두': [['벤치프레스', 4, 8], ['인클라인덤벨프레스', 3, 10], ['케이블크로스오버', 3, 12], ['딥스', 3, 10], ['케이블푸시다운', 3, 12]],
    '등·이두': [['랫풀다운', 4, 10], ['바벨로우', 4, 8], ['시티드케이블로우', 3, 12], ['바벨컬', 3, 10], ['해머컬', 3, 12]],
    '하체·어깨': [['스쿼트', 4, 8], ['레그프레스', 3, 12], ['레그컬', 3, 12], ['오버헤드프레스', 3, 8], ['사이드레터럴레이즈', 4, 12]],
  } },
  { key: 'ppl', name: '밀기·당기기·하체', week: '주 5~6회 · 일요일 휴식', rest: [0], days: {
    '밀기': [['벤치프레스', 4, 8], ['오버헤드프레스', 3, 8], ['인클라인덤벨프레스', 3, 10], ['사이드레터럴레이즈', 3, 12], ['케이블푸시다운', 3, 12]],
    '당기기': [['데드리프트', 3, 5], ['풀업', 3, 8], ['바벨로우', 3, 10], ['페이스풀', 3, 15], ['바벨컬', 3, 12]],
    '하체': [['스쿼트', 4, 8], ['루마니안데드리프트', 3, 10], ['레그프레스', 3, 12], ['레그익스텐션', 3, 12], ['카프레이즈', 3, 15]],
  } },
];
function applyProgram(key) {
  const p = STARTER_PROGRAMS.find((x) => x.key === key);
  if (!p) return false;
  state.profile.split = { days: Object.keys(p.days), rest: [...p.rest] };
  const routines = (state.profile.routines ??= {});
  for (const [label, items] of Object.entries(p.days)) {
    if (!routineOf(label)) routines[label] = items.map(([name, sets, reps]) => ({ name, sets, reps, minutes: null }));   // 같은 이름의 내 루틴은 그대로
  }
  return true;
}
let onboardStep = 0;
function needsOnboarding() {
  if (window.SKIP_ONBOARDING) return false;   // 테스트용 (사진 인식의 FAKE_VISION처럼 init 스크립트가 심는다)
  return !readUi().onboarded && !recordedDays() && !splitCfg() && !Object.keys(state.profile.routines || {}).length;
}
function openOnboard(step = 0) {
  onboardStep = step;
  renderOnboard();
  if (!$('#onboardSheet').hidden) return;
  $('#onboardSheet').hidden = false;
  layerOpened('onboard');
}
function closeOnboard(fromPop = false) {
  if ($('#onboardSheet').hidden) return;
  saveUi({ onboarded: 1 });       // 건너뛰어도 다시 묻지 않는다 (도움말에서 다시 열 수 있다)
  $('#onboardSheet').hidden = true;
  layerClosed('onboard', fromPop);
}
function renderOnboard() {
  $('#onboardStep').textContent = `${onboardStep + 1} / 3`;
  const goal = state.profile.goalMode;
  const b = state.profile.body || {};
  const w = Number(day().weight) || '';
  const body = $('#onboardBody');
  if (onboardStep === 0) {
    body.innerHTML = `<h3 class="ob-q">무엇이 목표예요?</h3>
      <div class="ob-choices">${[['cut', '다이어트', '체지방 줄이기'], ['keep', '유지', '지금 몸 유지 · 건강'], ['bulk', '벌크업', '근육 · 체중 늘리기']].map(([k, t, d]) =>
        `<button type="button" class="ob-choice ${goal === k ? 'on' : ''}" data-ob-goal="${k}"><b>${t}</b><span>${d}</span></button>`).join('')}</div>
      <button type="button" class="link-btn ob-skip" data-ob-step="1">건너뛰기</button>`;
  } else if (onboardStep === 1) {
    body.innerHTML = `<h3 class="ob-q">내 정보 <span class="muted">(선택)</span></h3>
      <div class="seg ob-sex">${[['m', '남'], ['f', '여']].map(([k, t]) => `<button type="button" class="${b.sex === k ? 'on' : ''}" data-ob-sex="${k}">${t}</button>`).join('')}</div>
      <div class="ob-grid">
        <label>나이<span><input type="number" inputmode="numeric" min="10" max="100" id="obAge" value="${b.age ?? ''}"><em>세</em></span></label>
        <label>키<span><input type="number" inputmode="decimal" min="100" max="230" id="obHeight" value="${b.height ?? ''}"><em>cm</em></span></label>
        <label>체중<span><input type="number" inputmode="decimal" min="20" max="300" step="0.1" id="obWeight" value="${w}"><em>kg</em></span></label>
      </div>
      <button type="button" class="primary ob-next" data-ob-info>다음</button>`;
  } else {
    body.innerHTML = `<h3 class="ob-q">어떻게 운동할까요?</h3>
      <div class="ob-programs">${STARTER_PROGRAMS.map((p) => `<button type="button" class="ob-program" data-ob-program="${p.key}">
        <b>${p.name}</b><span class="muted">${p.week}</span><small>${Object.keys(p.days).join(' → ')}</small></button>`).join('')}</div>
      <button type="button" class="link-btn ob-skip" data-ob-done>내 방식대로 할게요</button>`;
  }
}
function finishOnboard() {
  save();
  closeOnboard();
  showTab('workouts');
  render();
}

function renderSplit() {
  const card = $('#splitCard');
  const cfg = splitCfg();
  const d = day();
  const hasWork = d.workouts.length > 0;
  if (splitEdit) {
    const e = splitEdit;
    card.hidden = false;
    card.innerHTML = `<h3>분할 정하기</h3>
      <div class="split-n">${[2, 3, 4, 5, 6].map((n) => `<button type="button" class="chip ${e.days.length === n ? 'on' : ''}" data-split-n="${n}">${n}분할</button>`).join('')}</div>
      <div class="split-names">${e.days.map((x, i) => `<label><span>${i + 1}일차</span><input value="${esc(x)}" data-split-name="${i}" autocomplete="off"></label>`).join('')}</div>
      <p class="hint">쉬는 요일 (누르면 휴식일)</p>
      <div class="split-rest">${[1, 2, 3, 4, 5, 6, 0].map((w) => `<button type="button" class="chip ${e.rest.includes(w) ? 'on' : ''}" data-split-rest="${w}">${WEEKDAYS[w]}</button>`).join('')}</div>
      <div class="split-actions"><button type="button" class="primary" data-split-save>저장</button>
        <button type="button" data-split-cancel>취소</button>
        ${cfg ? '<button type="button" class="link-btn" data-split-clear>분할 안 쓰기</button>' : ''}</div>`;
    return;
  }
  if (!cfg) {
    // 아직 안 정했으면 운동 없는 날에만 한 줄로 권한다
    card.hidden = hasWork;
    card.innerHTML = `<p class="split-invite">분할과 쉬는 요일을 정해 두면 <b>오늘 무슨 운동 차례인지</b>, 지난번 그 날 뭘 했는지 바로 꺼내 드려요.</p>
      <button type="button" data-split-setup>분할 정하기</button>`;
    return;
  }
  card.hidden = false;
  const label = todaySplit();
  const k = cfg.days.indexOf(label);
  const week = `<div class="split-week">${splitWeek().map((x) => `<div class="split-day ${x.kind}" title="${esc(x.label || '')}"><span>${WEEKDAYS[weekdayOf(x.date)]}</span><b>${esc(splitShort(x.label) || '·')}</b></div>`).join('')}</div>`;
  const chips = `<div class="chips split-pick">${cfg.days.map((x) => `<button type="button" class="chip ${x === (d.split || (hasWork ? '' : label)) ? 'on' : ''}" data-split-pick="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
  if (hasWork) {
    // 운동 중엔 한 줄만 (카드가 주인공) — 분할을 안 적었으면 적게 한다(그래야 다음 차례가 맞는다)
    card.innerHTML = d.split
      ? `<div class="split-line"><span>오늘: <b>${esc(d.split)}</b> <span class="muted">${cfg.days.length}분할 ${k + 1}일차</span></span>
          <button type="button" class="link-btn" data-split-change>바꾸기</button></div>${splitPickOpen ? chips : ''}`
      : `<p class="split-invite">오늘 운동은 어느 날이었나요? <span class="muted">(적어 두면 다음 차례가 맞아요)</span></p>${chips}`;
    return;
  }
  if (isRestDay() && !d.split && restAnyway !== currentDate) {
    card.innerHTML = `<h3>오늘은 쉬는 날이에요</h3>${week}
      <p class="hint">다음 운동은 <b>${esc(nextSplit())}</b> 차례예요.</p>
      <div class="split-actions"><button type="button" data-rest-anyway>그래도 운동할래요</button>
        <button type="button" class="link-btn" data-split-setup>분할 설정</button></div>`;
    return;
  }
  const last = lastSessionOf(label);
  // 그 분할을 아직 안 해 봤어도 같은 이름의 루틴(초보 프로그램 등)이 있으면 그 목록을 보여 준다
  const routine = !last ? routineOf(label) : null;
  card.innerHTML = `<div class="card-head"><h3>오늘은 <span class="accent">${esc(label)}</span> 차례</h3>
      <span class="muted">${cfg.days.length}분할 ${k + 1}일차</span></div>
    ${week}${chips}
    ${last ? `<p class="split-last">↩ 지난번 ${esc(label)} <span class="muted">${fmtDate(last.date)} · ${last.workouts.length}종</span></p>
      <ul class="split-list">${last.workouts.slice(0, 10).map((w) => `<li><b>${esc(w.name)}</b> <span class="muted">${esc(setsText(w))}</span></li>`).join('')}</ul>`
      : routine?.length ? `<p class="split-last">${esc(label)} 루틴 <span class="muted">${routine.length}종</span></p>
      <ul class="split-list">${routine.slice(0, 10).map((it) => `<li><b>${esc(it.name)}</b> <span class="muted">${it.sets}세트${isCardioName(it.name) || it.reps == null ? '' : ` × ${Array.isArray(it.reps) ? it.reps.join('/') : it.reps}회`}</span></li>`).join('')}</ul>`
      : `<p class="hint">아직 ${esc(label)} 기록이 없어요. 오늘 하는 운동이 다음번 ${esc(label)}의 기준이 돼요.</p>`}
    <div class="split-actions">
      ${last ? `<button type="button" class="primary" data-split-start="${esc(label)}">지난번 ${esc(label)}대로 시작</button>`
        : routine?.length ? `<button type="button" class="primary" data-split-routine="${esc(label)}">${esc(label)} 루틴으로 시작</button>` : ''}
      <button type="button" data-split-own="${esc(label)}">${last || routine?.length ? '직접 넣을게요' : `${esc(label)}로 시작`}</button>
      <button type="button" class="link-btn" data-split-setup>분할 설정</button>
    </div>`;
}

function renderPlan() {
  const card = $('#planCard');
  const items = planItems();
  const routines = Object.keys(state.profile.routines || {});
  if (!items) {
    // 아직 안 골랐으면 고를 수 있게만 해 둔다
    card.hidden = !routines.length || day().workouts.length > 0 || !!splitCfg();   // 분할을 쓰면 위 "오늘의 운동"이 대신한다
    if (!card.hidden) {
      card.innerHTML = `<h3>오늘의 계획</h3>
        <p class="hint">루틴을 걸어두면 뭘 했고 뭐가 남았는지 보여드려요.</p>
        <div class="chips">${routines.map((r) => `<button class="chip" data-set-plan="${esc(r)}">${esc(r)}</button>`).join('')}</div>`;
    }
    return;
  }
  card.hidden = false;
  const doneCnt = items.filter((i) => i.hit).length;
  card.innerHTML = `
    <div class="card-head">
      <h3>${esc(day().plan)}</h3>
      <span class="muted">${doneCnt}/${items.length} 완료</span>
    </div>
    <div class="bar ${doneCnt >= items.length ? 'full' : ''}">
      <span style="width:${Math.round(doneCnt / items.length * 100)}%"></span>
    </div>
    <div class="plan-list">
      ${items.map((i) => `<div class="plan-row ${i.hit ? 'hit' : ''}">
        <span><span class="plan-mark ${i.hit ? 'hit' : i.added ? 'added' : ''}" aria-label="${i.hit ? '했음' : i.added ? '넣음' : '안 함'}"></span>${esc(i.name)}</span>
        <span class="muted">${i.done}/${i.target}세트${
          !i.added ? ` <button class="link-btn" data-plan-add="${esc(i.name)}:${i.target}">+ 추가</button>` : ''}</span>
      </div>`).join('')}
    </div>
    <button class="link-btn" data-clear-plan="1">계획 내리기</button>`;
}

function renderRoutines() {
  const list = Object.entries(state.profile.routines || {});
  const hasToday = day().workouts.length > 0;
  $('#routineCard').hidden = !list.length && !hasToday;
  $('#routineCard').innerHTML = `
    <h3>내 루틴</h3>
    ${list.length ? list.map(([key, items]) => `
      <div class="item routine">
        <div>
          <strong>${esc(key)}</strong>
          <p class="hint">${items.map((i) => esc(i.name)).join(', ')} · ${items.reduce((s, i) => s + i.sets, 0)}세트</p>
        </div>
        <span class="routine-btns">
          <button data-load-routine="${esc(key)}" class="primary">불러오기</button>
          <button class="del" data-del-routine="${esc(key)}" aria-label="삭제">✕</button>
        </span>
      </div>`).join('')
      : '<p class="hint">자주 하는 운동을 루틴으로 저장해두면 한 번에 불러올 수 있어요.</p>'}
    ${hasToday ? '<button id="saveRoutineBtn" class="wide-btn">오늘 운동을 루틴으로 저장</button>' : ''}`;
}

function renderSuggestions() {
  // 내가 쓴 이름을 앞에 두고, 안 써 본 흔한 운동을 뒤에 붙인다.
  // 이름이 같은지는 metKey 기준으로 보므로 대소문자·앞뒤 공백 차이로 중복되지 않는다.
  const mine = new Set();
  const seen = new Set();
  const exNames = [];
  const myFoods = new Set();
  Object.values(state.days).forEach((d) => {
    d.workouts.forEach((w) => mine.add(w.name));
    d.meals.forEach((m) => myFoods.add(m.name));
  });
  [...mine, ...COMMON_EX].forEach((n) => {
    const key = metKey(n);
    if (!key || seen.has(key)) return;
    seen.add(key);
    exNames.push(n);
  });
  $('#exSuggestions').innerHTML = exNames.map((n) => `<option value="${esc(n)}">`).join('');
}

// ---------- 음식 이름 자동완성 ----------
// "자주 먹는 음식" 칩을 없애고, 이름을 몇 글자만 쳐도 아래에 후보를 띄운다(사용자: '가'만 쳐도 가자미구이).
// 순서: 내가 먹은 음식(많이 먹은 순) → 음식 표. 각각 앞부분이 같은 것 먼저, 그다음 중간에 들어 있는 것.
// 브라우저 기본 datalist는 휴대폰에서 키보드 위 작은 줄로만 떠서 안 보였다.
const FOOD_SUGGEST_MAX = 8;
const JAMO_INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
let foodSuggestItems = [];
let foodSuggestActive = -1;
function initialOf(ch) {
  const c = (ch ?? '').charCodeAt(0) - 0xac00;
  return c >= 0 && c < 11172 ? JAMO_INITIALS[Math.floor(c / 588)] : null;
}
// 0 = 앞부분이 같음, 1 = 중간에 들어 있음, -1 = 아님. 끝 글자가 치는 중인 자음이면('가ㅈ') 그 자음으로 시작하는 글자와 맞춘다.
function foodMatch(name, q) {
  const n = foodName(name);
  const last = q.at(-1);
  if (last && JAMO_INITIALS.includes(last)) {
    const head = q.slice(0, -1);
    const next = n[head.length];
    return n.startsWith(head) && next && (initialOf(next) === last || next === last) ? 0 : -1;
  }
  if (n.startsWith(q)) return 0;
  return n.includes(q) ? 1 : -1;
}
function foodCandidates(q) {
  if (!q) return [];
  const out = [];
  const seen = new Set();
  const push = (name, meal) => {
    const k = foodName(name);
    if (!k || seen.has(k) || out.length >= FOOD_SUGGEST_MAX) return;
    seen.add(k);
    out.push({ name, meal });
  };
  const mine = favoriteFoods();
  for (const pass of [0, 1]) mine.forEach((f) => { if (foodMatch(f.meal.name, q) === pass) push(f.meal.name, f.meal); });
  const table = [...Object.keys(state.profile.foods || {}), ...FOOD_NAMES];
  for (const pass of [0, 1]) {
    table.filter((n) => foodMatch(n, q) === pass).sort((a, b) => a.length - b.length).forEach((n) => push(n, null));
  }
  return out;
}
// 자동완성이 붙는 칸은 둘이다: 식단 폼의 이름 칸('food')과 식판 검토 화면에서 이름을 고치는 칸('scan').
// 검토 화면에도 붙인 이유 — 급식 식판은 자동 추측이 자주 틀려서(진짜 식판 사진에서 담긴 것이
// 후보 3개 안에 든 상자가 1/7) **이름을 사람이 고르는 것이 이 기능의 핵심**인데, 거기만 전체를
// 손으로 쳐야 했다. 열린 줄은 한 번에 하나라서 #scanSuggest도 화면에 하나뿐이다.
let suggestKind = 'food';     // pickFood가 "방금 그린 목록이 어느 칸 것인지" 알아야 해서 남긴다
function suggestEls(kind) {
  return kind === 'scan'
    ? { input: $('.scan-type'), box: $('#scanSuggest') }
    : { input: $('#foodName'), box: $('#foodSuggest') };
}
function renderFoodSuggest(kind) {
  suggestKind = kind;
  const { input, box } = suggestEls(kind);
  if (!input || !box) return;
  const q = foodName(input.value);
  let items = document.activeElement === input ? foodCandidates(q) : [];
  if (items.length === 1 && foodName(items[0].name) === q) items = [];   // 이미 다 친 이름 하나뿐이면 안 띄운다
  foodSuggestItems = items;
  foodSuggestActive = Math.min(foodSuggestActive, items.length - 1);
  box.hidden = !items.length;
  input.setAttribute('aria-expanded', String(!!items.length));
  box.innerHTML = items.map((f, i) => {
    const info = f.meal ? [f.meal.amount, Number(f.meal.kcal) > 0 ? `${f.meal.kcal}kcal` : ''].filter(Boolean).join(' · ') : '';
    return `<button type="button" role="option" class="suggest-item${i === foodSuggestActive ? ' on' : ''}" data-food-pick="${i}" aria-selected="${i === foodSuggestActive}">
      <span>${esc(f.name)}</span>${info ? `<small>${esc(info)}</small>` : ''}</button>`;
  }).join('');
  if (items.length) fitSuggest(kind, input, box);
}

// 목록이 칸 아래에 다 안 들어가면 **위로 뒤집고**, 그래도 넘치면 높이를 줄인다.
// 검토 화면은 창 안(overflow-y: auto)이라 아래가 잘렸다 — 식판은 줄이 5~7개라 아래쪽 줄이 흔하고,
// 휴대폰은 키보드가 아래를 더 가린다. 아래쪽 줄에서 후보가 한 줄만 보이던 것을 고친 것.
function fitSuggest(kind, input, box) {
  // 휴대폰은 키보드가 화면 아래를 덮는데 innerHeight는 그대로다 — visualViewport가 실제로 보이는 높이다.
  // getBoundingClientRect는 레이아웃 뷰포트 기준이고, visualViewport.offsetTop이 그 안에서 실제로 보이는 자리다.
  const vv = window.visualViewport;
  const seen = vv ? { top: vv.offsetTop, bottom: vv.offsetTop + vv.height } : { top: 0, bottom: window.innerHeight };
  const sheet = kind === 'scan' ? $('#scanBody')?.getBoundingClientRect() : null;
  const host = sheet
    ? { top: Math.max(sheet.top, seen.top), bottom: Math.min(sheet.bottom, seen.bottom) }
    : seen;
  const ir = input.getBoundingClientRect();
  const below = host.bottom - ir.bottom - 8;
  const above = ir.top - host.top - 8;
  box.classList.remove('up');
  box.style.maxHeight = '';
  // CSS 상한(.suggest의 max-height)이 걸린 **실제 높이**로 견준다. 속 내용 높이(scrollHeight)로 보면
  // 목록 안에서 스크롤될 뿐인데도 넘친다고 보고 쓸데없이 줄인다.
  const tall = box.getBoundingClientRect().height;
  if (tall > below && above > below) box.classList.add('up');
  const room = Math.floor(box.classList.contains('up') ? above : below);
  if (tall > room) box.style.maxHeight = `${Math.max(72, room)}px`;
}
function hideFoodSuggest(kind) {
  foodSuggestItems = [];
  foodSuggestActive = -1;
  const { input, box } = suggestEls(kind);
  if (box) box.hidden = true;
  if (input) input.setAttribute('aria-expanded', 'false');
}
// 고르면 이름을 채우고, 먹어 본 음식이면 지난번 양도 채운다(칼로리는 표로 다시 계산 — 표에 없으면 지난번 칼로리).
function pickFood(i) {
  const f = foodSuggestItems[i];
  if (!f) return;
  if (suggestKind === 'scan') {        // 검토 화면: 양·칼로리까지 scanSetName이 채우고 줄을 닫는다
    return scanSetName(Number(suggestEls('scan').input?.dataset.scanType ?? -1), f.name);
  }
  $('#foodName').value = f.name;
  if (f.meal?.amount && !$('#foodAmount').value.trim()) $('#foodAmount').value = f.meal.amount;
  kcalTouched = false;
  updateMealHint();
  if (f.meal && !$('#foodKcal').value && Number(f.meal.kcal) > 0) {
    $('#foodKcal').value = f.meal.kcal;
    $('#foodProtein').value = Number(f.meal.protein) > 0 ? f.meal.protein : '';
    kcalTouched = true;
    updateMealHint();
  }
  hideFoodSuggest('food');
  $('#foodAmount').focus();
}

function findWorkout(id) {
  return day().workouts.find((w) => w.id === id);
}

// 합계에 영향을 주는 값이 바뀌었을 때 (음식 추천 목록은 그대로 두고) 다시 그린다.
function refreshTotals() {
  renderWorkouts();
  renderMeals();
  renderHistory();
}

// ---------- 날짜 이동 연출 ----------
// 날짜만 조용히 바뀌면 바뀐 걸 알아채기 어렵다. 내용이 옆에서 밀려 들어오게 하고
// 요일이 적힌 알약을 잠깐 띄운다.
const MAIN = document.querySelector('main');
const SLIDE_PX = 60;              // 이만큼 쓸어야 날짜가 넘어간다
let pillTimer = null;

function reduceMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
function dateLabel(date) {
  const d = new Date(date + 'T00:00:00');
  const w = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
  const rel = date === todayStr() ? ' · 오늘'
    : date === shiftDate(todayStr(), -1) ? ' · 어제'
    : date === shiftDate(todayStr(), 1) ? ' · 내일' : '';
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${w})${rel}`;
}
// ---------- 날짜가 바뀌면 오늘로 ----------
// 휴대폰은 앱을 닫지 않고 두었다가 다음 날 다시 여는 일이 잦다. 그러면 화면이 어제에 머물러
// **오늘 운동이 어제 날짜로 들어가고**, "오늘"에만 뜨는 ⏱ 휴식 버튼도 운동을 넣는 순간 사라졌다
// (사용자: "쉬는 시간 타이머가 없어진 것 같다"). 앱으로 돌아올 때 날이 바뀌었으면 오늘로 옮긴다.
// 일부러 지난 날짜를 보고 있었으면 그대로 두고, 자정을 넘겨 운동하는 중(운동 시간 재는 중·휴식 중)이면
// 이번엔 건너뛰고 다음에 돌아올 때 다시 본다.
let openedToday = todayStr();
function followToday() {
  const t = todayStr();
  if (t === openedToday) return;
  if (currentDate !== openedToday) { openedToday = t; return; }   // 다른 날을 보고 있었다
  if (sessionOn() || restEndAt) return;
  openedToday = t;
  currentDate = t;
  render();
  showDatePill();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) followToday(); });
window.addEventListener('pageshow', followToday);
window.addEventListener('focus', followToday);

function showDatePill() {
  const el = $('#datePill');
  el.textContent = dateLabel(currentDate);
  // 탭 바로 아래에 띄운다. 화면 크기에 따라 헤더 높이가 달라져서 그때그때 잰다.
  el.style.top = `${document.querySelector('.tabs').getBoundingClientRect().bottom + 6}px`;
  el.hidden = false;
  el.classList.remove('pop');
  void el.offsetWidth;            // 같은 방향으로 연달아 넘겨도 다시 재생되게
  el.classList.add('pop');
  clearTimeout(pillTimer);
  pillTimer = setTimeout(() => { el.hidden = true; }, 1200);
}
// 날짜 넘김 연출: 화면 전체(main)가 진행 방향으로 빠져나갔다가, 반대편에서 다시 들어온다.
// 나가는 것과 들어오는 것을 같은 요소 하나로 처리해야 방향이 엇갈리지 않는다.
// (예전에는 main이 제자리로 튕겨 돌아오는 동시에 패널이 반대로 들어와 서로 상쇄됐다)
const LEAVE_MS = 120;
const ENTER_MS = 300;
const SLIDE_OUT = 32;             // 나갈 때 옆으로 비키는 정도 (%)
let animating = false;

let animTimers = [];
function clearAnim() {
  animTimers.forEach(clearTimeout);
  animTimers = [];
}

// dir: 1이면 다음 날, -1이면 이전 날
function goToDate(date, dir) {
  if (date === currentDate) return;
  if (reduceMotion() || !dir) {
    currentDate = date;
    render();
    showDatePill();
    return;
  }
  // 날짜는 먼저 확정한다. 연출이 끝날 때 바꾸면 빠르게 두 번 누를 때
  // 두 번째가 같은 날짜를 가리켜 하루만 넘어간다.
  currentDate = date;
  clearAnim();                    // 진행 중이던 연출은 접고 지금 위치에서 이어서
  animating = true;
  MAIN.classList.remove('dragging', 'entering', 'no-anim');
  MAIN.classList.add('leaving');
  MAIN.style.transform = `translateX(${dir > 0 ? -SLIDE_OUT : SLIDE_OUT}%)`;
  MAIN.style.opacity = '0';

  animTimers.push(setTimeout(() => {
    render();
    showDatePill();
    window.scrollTo(0, 0);        // 새 날짜는 맨 위부터 보이게

    // 반대편에 순간이동시켜 놓고
    MAIN.classList.remove('leaving');
    MAIN.classList.add('no-anim');
    MAIN.style.transform = `translateX(${dir > 0 ? SLIDE_OUT : -SLIDE_OUT}%)`;
    void MAIN.offsetWidth;        // 여기서 한 번 끊어줘야 아래 값이 애니메이션으로 이어진다

    // 제자리로 쫀득하게 들어온다
    MAIN.classList.remove('no-anim');
    MAIN.classList.add('entering');
    MAIN.style.transform = '';
    MAIN.style.opacity = '';
    animTimers.push(setTimeout(() => {
      MAIN.classList.remove('entering');
      animating = false;
    }, ENTER_MS));
  }, LEAVE_MS));
}
function stepDate(delta) {
  goToDate(shiftDate(currentDate, delta), delta);
}

// ---------- 이벤트 ----------
document.querySelectorAll('.tab').forEach((btn) => btn.addEventListener('click', () => showTab(btn.dataset.tab)));
function showTab(name) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === name));
  if (name === 'history' && historyStale) renderHistory();   // 안 보일 때 미뤄 둔 걸 지금
  renderRestFab();
}

$('#date').addEventListener('change', (e) => {
  const next = e.target.value || todayStr();
  goToDate(next, next > currentDate ? 1 : -1);
});
$('#prevDay').addEventListener('click', () => stepDate(-1));
$('#nextDay').addEventListener('click', () => stepDate(1));

$('#todayBtn').addEventListener('click', () => {
  const t = todayStr();
  goToDate(t, t > currentDate ? 1 : -1);
});
$('#historySearch').addEventListener('input', renderCalSearch);
$('#liftPick').addEventListener('change', (e) => { liftPick = e.target.value; renderLiftChart(); });
$('#volPick').addEventListener('change', (e) => { volPart = e.target.value; renderVolumeChart(); });
document.addEventListener('input', (e) => {
  if (e.target.dataset.splitName != null) {
    if (splitEdit) splitEdit.days[Number(e.target.dataset.splitName)] = e.target.value;   // 저장은 "저장"을 눌러야
  } else if (e.target.id === 'weeklyGoal') {
    const v = Number(e.target.value);
    state.profile.weeklyGoal = v > 0 ? Math.min(7, v) : 3;
    saveSoon();
    $('#streakMsg').textContent = '';
  } else if (e.target.dataset.partGoal) {
    const v = Number(e.target.value);
    (state.profile.partGoals ??= {});
    if (v > 0) state.profile.partGoals[e.target.dataset.partGoal] = Math.min(60, v);
    else delete state.profile.partGoals[e.target.dataset.partGoal];
    saveSoon();
  } else if (e.target.dataset.volGoal) {
    const v = Number(e.target.value);
    (state.profile.volGoals ??= {});
    if (v > 0) state.profile.volGoals[e.target.dataset.volGoal] = Math.min(200000, Math.round(v));
    else delete state.profile.volGoals[e.target.dataset.volGoal];
    saveSoon();
    renderVolumeChart();   // 목표 칸은 포커스가 있어서 다시 안 그려지고, 그래프만 갱신된다
  }
});
$('#undoBtn').addEventListener('click', undo);

// 좌우로 쓸어서 날짜 이동. 손가락을 따라 내용이 밀리고, 덜 쓸면 제자리로 돌아온다.
// 세로 스크롤을 방해하면 안 되므로 가로로 확실히 움직였을 때만 따라간다.
let touch = null;
MAIN.addEventListener('touchstart', (e) => {
  if (animating) { touch = null; return; }
  touch = e.touches.length === 1
    ? { x: e.touches[0].clientX, y: e.touches[0].clientY, engaged: false }
    : null;
}, { passive: true });

MAIN.addEventListener('touchmove', (e) => {
  if (!touch || e.touches.length !== 1) return;
  const dx = e.touches[0].clientX - touch.x;
  const dy = e.touches[0].clientY - touch.y;
  if (!touch.engaged) {
    if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) { touch = null; return; }  // 세로 스크롤
    if (Math.abs(dx) < 16) return;
    touch.engaged = true;
    MAIN.classList.add('dragging');
  }
  MAIN.style.transform = `translateX(${dx * 0.45}px)`;   // 손가락을 따라오되 살짝 저항이 있게
}, { passive: true });

function endSwipe(dx) {
  MAIN.classList.remove('dragging');
  MAIN.style.transform = '';
  if (Math.abs(dx) < SLIDE_PX) return;
  stepDate(dx < 0 ? 1 : -1);
}
MAIN.addEventListener('touchend', (e) => {
  if (!touch) return;
  const engaged = touch.engaged;
  const dx = e.changedTouches[0].clientX - touch.x;
  touch = null;
  endSwipe(engaged ? dx : 0);
}, { passive: true });
MAIN.addEventListener('touchcancel', () => {
  if (!touch) return;
  touch = null;
  endSwipe(0);
}, { passive: true });

$('#themeBtn').addEventListener('click', () => {
  state.profile.theme = state.profile.theme === 'light' ? 'dark' : 'light';
  save();
  applyTheme();
});

$('#bodyWeight').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  day().weight = v > 0 ? v : null;        // 그 날의 체중으로 기록
  if (v > 0) state.profile.weight = v;    // 기본값 캐시
  saveSoon();
  refreshTotals();
});

// 몸 변화 창: 칸 4개 (치는 동안엔 그래프만, 다 치면 전체)
$('#bodyInputs').addEventListener('input', (e) => {
  const key = e.target.dataset.bodyKey;
  if (!key) return;
  const v = Number(e.target.value);
  day()[key] = v > 0 ? v : null;
  if (key === 'weight' && v > 0) state.profile.weight = v;   // 기본값 캐시 (소모 칼로리 체중 칸과 같은 규칙)
  bodyMetric = key;                                          // 고치는 지표의 그래프를 보여 준다
  saveSoon();
  renderWeightChart();
});
// change는 다음 칸으로 포커스가 옮겨 가는 도중에 온다 — 바로 다시 그리면 치려던 칸이 바뀌어 입력이 사라진다(테스트에서 났다)
$('#bodyInputs').addEventListener('change', () => { flushSave(); setTimeout(render, 0); });
$('#bodySeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-body-metric]');
  if (!b) return;
  bodyMetric = b.dataset.bodyMetric;
  renderWeightChart();
});
$('#bodyPhotoFile').addEventListener('click', (e) => { e.target.value = ''; });   // 같은 사진을 다시 고를 수 있게 먼저 비운다
$('#bodyPhotoFile').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const id = await savePhoto(f);
    (day().bodyPhotos ??= []).push({ id });
    bodyCmp[1] = id;                // 방금 찍은 사진을 "후"로
    save();
    renderBodyPhotos();
  } catch {
    alert('사진을 저장하지 못했어요. 기기 저장 공간을 확인해 주세요.');
  }
});
$('#bodyPhotos').addEventListener('change', (e) => {
  const s = e.target.closest('[data-body-cmp]');
  if (!s) return;
  bodyCmp[Number(s.dataset.bodyCmp)] = s.value;
  renderBodyPhotos();
});
$('#bodyPhotos').addEventListener('click', (e) => {
  const b = e.target.closest('[data-body-del]');
  if (!b) return;
  const [date, id] = b.dataset.bodyDel.split('|');
  if (!confirm(`${fmtDate(date)} 눈바디 사진을 지울까요?`)) return;
  pushUndo('눈바디 사진 삭제함');
  const d = state.days[date];
  d.bodyPhotos = (d.bodyPhotos || []).filter((p) => p.id !== id);
  markDeleted(id, date);            // 다른 기기와 합칠 때도 지워지게
  photosToDrop.push(id);            // 되돌리기 시간이 지나면 사진도 지운다
  save();
  renderBodyPhotos();
});

$('#exName').addEventListener('input', updateExHint);
$('#perSetToggle').addEventListener('click', () => {
  if (formUniform) {
    perSet = perSetFromCommon();                      // 한 칸에 적던 값으로 표를 채운다
    perSetSpare = [];
  } else {
    $('#exWeight').value = perSet[0]?.weight ?? '';   // 표의 1세트 값을 한 칸으로
    $('#exReps').value = perSet[0]?.reps ?? 10;
  }
  formUniform = !formUniform;
  perSetTouched = true;
  renderPerSet();
});
$('#exSets').addEventListener('input', () => { resizePerSet(); resizePartners(); });
// 빈칸으로 두고 나가면 지금 표의 세트 수로 되돌린다
$('#exSets').addEventListener('change', () => { if (!setCountInput()) $('#exSets').value = formUniform ? 3 : perSet.length; });
$('#workoutForm').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sets-step]');
  if (!b) return;
  const n = Math.max(1, Math.min(20, (setCountInput() || (formUniform ? 3 : perSet.length)) + Number(b.dataset.setsStep)));
  $('#exSets').value = n;
  resizePerSet();
  resizePartners();
});
$('#exRest').addEventListener('change', () => { restTouched = true; renderRestFab(); });
$('#ssAdd').addEventListener('click', () => addPartner());
$('#ssBox').addEventListener('input', (e) => {
  const ds = e.target.dataset;
  if (ds.pn != null) {
    const p = partners[Number(ds.pn)];
    if (!p) return;
    p.name = e.target.value;
    if (!p.touched) {
      p.sets = partnerSets(p.name.trim(), formSetCount());
      p.spare = [];
      $(`#ssRows${ds.pn}`).innerHTML = partnerRowsHtml(p, Number(ds.pn));   // 이름 칸은 그대로 두고 표만 (치는 중이라)
    }
    $(`#ssHint${ds.pn}`).innerHTML = partnerHint(p.name.trim());
  } else if (ds.ppdv) {
    const [k, i, d, field] = ds.ppdv.split(':');
    const row = partners[Number(k)]?.sets[Number(i)];
    if (!row) return;
    formDropSet(row, Number(d), field, e.target.value);
    partners[Number(k)].touched = true;
  } else if (ds.pps) {
    const [k, i, field] = ds.pps.split(':');
    const row = partners[Number(k)]?.sets[Number(i)];
    if (!row || (field !== 'weight' && field !== 'reps')) return;
    row[field] = e.target.value === '' ? null : nonNeg(e.target.value);
    partners[Number(k)].touched = true;
  }
});
$('#ssBox').addEventListener('click', (e) => {
  const pb = e.target.closest('button');
  if (pb?.dataset.ppd || pb?.dataset.ppdx) {
    const [k, i, d] = (pb.dataset.ppd || pb.dataset.ppdx).split(':').map(Number);
    const row = partners[k]?.sets[i];
    if (!row) return;
    if (pb.dataset.ppd) formDropAdd(row, partners[k].name);
    else formDropDel(row, d);
    partners[k].touched = true;
    $(`#ssRows${k}`).innerHTML = partnerRowsHtml(partners[k], k);
    return;
  }
  const pw = e.target.closest('[data-ppw]')?.dataset.ppw;
  if (pw) {
    const [k, i] = pw.split(':').map(Number);
    const row = partners[k]?.sets[i];
    if (!row) return;
    if (row.warmup) delete row.warmup;
    else row.warmup = true;
    partners[k].touched = true;
    $(`#ssRows${k}`).innerHTML = partnerRowsHtml(partners[k], k);
    return;
  }
  const k = e.target.closest('[data-pdel]')?.dataset.pdel;
  if (k == null) return;
  partners.splice(Number(k), 1);
  renderPartners();
});
$('#exHint').addEventListener('click', (e) => {
  const log = e.target.closest('[data-ex-log]');
  if (log) return openExSheet(log.dataset.exLog);
  const b = e.target.closest('[data-ss-suggest]');
  if (!b) return;
  b.dataset.ssSuggest.split('\n').forEach((n) => addPartner(n));
  updateExHint();
});
$('#perSetBox').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.psd != null && perSet[b.dataset.psd]) {
    formDropAdd(perSet[b.dataset.psd], $('#exName').value.trim());
    perSetTouched = true;
    renderPerSet();
    return;
  }
  if (b?.dataset.psdx) {
    const [i, k] = b.dataset.psdx.split(':').map(Number);
    if (perSet[i]) formDropDel(perSet[i], k);
    perSetTouched = true;
    renderPerSet();
    return;
  }
  const i = e.target.closest('[data-psw]')?.dataset.psw;
  if (i == null || !perSet[i]) return;
  if (perSet[i].warmup) delete perSet[i].warmup;
  else perSet[i].warmup = true;
  perSetTouched = true;
  renderPerSet();
});
$('#perSetBox').addEventListener('input', (e) => {
  if (e.target.dataset.psdv) {
    const [i, k, field] = e.target.dataset.psdv.split(':');
    if (perSet[i]) formDropSet(perSet[i], Number(k), field, e.target.value);
    perSetTouched = true;
    return;
  }
  const [i, field] = (e.target.dataset.ps || '').split(':');
  if (!perSet?.[i]) return;
  perSet[i][field] = e.target.value === '' ? null : nonNeg(e.target.value);
  perSetTouched = true;
});
$('#dayNote').addEventListener('input', (e) => { day().note = e.target.value; saveSoon(); });
$('#dayNote').addEventListener('blur', flushSave);

$('#weightStep').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  state.profile.weightStep = v > 0 ? v : DEFAULT_PROFILE.weightStep;
  saveSoon();
});
$('#restSec').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  state.profile.restSec = v > 0 ? v : DEFAULT_PROFILE.restSec;
  saveSoon();
});
$('#sessionBtn').addEventListener('click', toggleSession);
$('#restStop').addEventListener('click', stopRest);
$('#restFab').addEventListener('click', () => startRest(Number($('#restFab').dataset.sec) || Number(state.profile.restSec) || DEFAULT_PROFILE.restSec));
const REST_NUDGE_MS = 10 * 1000;   // 사용자: "휴식시간 단위가 30초인데 10초로" (2026-12-02)
// 이번 휴식만 늘리거나 줄인다 (사용자: "어떤 날은 컨디션이 안 좋아, 그러면 임의로 30초 늘릴 수 있는 거야, 그 세트만").
// 그 운동의 기본 휴식은 안 건드린다 — 그건 카드 접힘 안의 휴식 고르기로 바꾼다.
// 남은 시간보다 더 줄이면 지금으로 맞춰 휴식이 끝난다(알림음 = 가라는 신호).
function nudgeRest(ms) {
  if (!restEndAt) return;
  restEndAt = Math.max(Date.now(), restEndAt + ms);
  saveUi();
  drawRest();
}
$('#restPlus').addEventListener('click', () => nudgeRest(REST_NUDGE_MS));
$('#restMinus').addEventListener('click', () => nudgeRest(-REST_NUDGE_MS));

$('#mealPhoto').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('#photoName').textContent = '넣는 중…';
  // 담는 동안 추가를 누르면 버리는 중인 앞 사진이 기록에 붙는다 — 끝날 때까지 막는다
  const submit = $('#mealForm button[type=submit]');
  submit.disabled = true;
  try {
    if (pendingPhoto) await deletePhoto(pendingPhoto);   // 다시 고르면 앞 사진은 버린다
    pendingPhoto = null;
    pendingPhoto = await savePhoto(file);
    $('#photoName').textContent = '✓ 첨부됨';
    // 이름을 아직 안 적었으면 사진으로 알아본다 (vision.js). 적었으면 그냥 붙이고, 넣을 때 그 사진을 배운다
    if (!$('#foodName').value.trim()) visionStart(pendingPhoto);
    else setVision(null);
  } catch (err) {
    pendingPhoto = null;
    $('#photoName').textContent = '';
    alert(`사진을 넣지 못했어요. ${err.message}`);
  } finally {
    submit.disabled = false;
  }
});

$('#foodName').addEventListener('input', updateMealHint);
$('#foodAmount').addEventListener('input', updateMealHint);
$('#foodKcal').addEventListener('input', () => { kcalTouched = true; updateMealHint(); });
$('#foodProtein').addEventListener('input', () => { kcalTouched = true; });
// 어느 칸인지를 **늘 적어서 부른다**. 빼면 전역 suggestKind에 기대게 되는데, 검토 화면이 'scan'으로
// 바꿔 둔 채 끝나면 식단 폼이 없는 #scanSuggest를 그리려 한다. (focus에 함수를 그대로 걸면 Event가
// kind로 들어가서 우연히 살아났다 — 그런 식으로 버티게 두지 않는다.)
$('#foodName').addEventListener('input', () => { foodSuggestActive = -1; renderFoodSuggest('food'); });
$('#foodName').addEventListener('focus', () => renderFoodSuggest('food'));
$('#foodName').addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('#foodName')) hideFoodSuggest('food'); }, 0));
// ↑↓ Enter ESC. 식단 폼과 검토 화면이 같이 쓴다. ESC는 목록만 닫고 **창까지 닫히지 않게** 막는다.
function suggestKeydown(e, kind) {
  const { box } = suggestEls(kind);
  if (!box || box.hidden) return false;
  const n = foodSuggestItems.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    foodSuggestActive = e.key === 'ArrowDown' ? (foodSuggestActive + 1) % n : (foodSuggestActive <= 0 ? n - 1 : foodSuggestActive - 1);
    renderFoodSuggest(kind);
  } else if (e.key === 'Enter' && foodSuggestActive >= 0) {
    e.preventDefault();
    pickFood(foodSuggestActive);
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    hideFoodSuggest(kind);
  } else return false;
  return true;
}
$('#foodName').addEventListener('keydown', (e) => suggestKeydown(e, 'food'));
// 후보를 누르는 순간 이름 칸의 포커스가 빠지면 목록이 먼저 닫혀 버린다 — 누르는 동안 포커스를 붙잡는다
['pointerdown', 'mousedown'].forEach((ev) => $('#foodSuggest').addEventListener(ev, (e) => e.preventDefault()));
$('#foodSuggest').addEventListener('click', (e) => {
  const b = e.target.closest('[data-food-pick]');
  if (b) pickFood(Number(b.dataset.foodPick));
});

// 하루 목표: 종류 탭·성별, 숫자 칸 (치는 동안엔 막대만 다시 그린다)
$('#goalCard').addEventListener('click', (e) => {
  const b = e.target.closest('[data-goal-mode], [data-goal-sex]');
  if (!b) return;
  if (b.dataset.goalMode) state.profile.goalMode = b.dataset.goalMode;
  else state.profile.body = { ...(state.profile.body || {}), sex: b.dataset.goalSex };
  save();
  renderMeals();
  renderWorkouts();
});
$('#goalCard').addEventListener('input', (e) => {
  const field = e.target.dataset.goalField;
  if (!field) return;
  const v = Number(e.target.value);
  if (field === 'goal' || field === 'proteinGoal') state.profile[field] = v > 0 ? v : null;
  else state.profile.body = { ...(state.profile.body || {}), [field]: v > 0 ? v : null };
  saveSoon();
  renderGoalBars();
  if (field === 'age' || field === 'height') {
    const basis = $('#goalForm').querySelector('.goal-basis');
    if (basis && goalMode() !== 'custom') {   // 근거 줄만 바꾼다 (칸은 그대로)
      const { bmr, exact, w } = bmrInfo();
      const m = GOAL_MODES[goalMode()];
      basis.textContent = `기초대사 ${bmr.toLocaleString()}${exact ? '' : '(체중으로 어림)'} × ${GOAL_ACTIVITY}${m.kcal ? ` ${m.kcal > 0 ? '+' : '−'} ${Math.abs(m.kcal)}` : ''} · 단백질 ${w}kg × ${m.protein}g`;
    }
  }
});

$('#mealForm').addEventListener('submit', (e) => {
  e.preventDefault();
  day().meals.push({
    id: uid(),
    type: $('#mealType').value,
    name: $('#foodName').value.trim(),
    amount: $('#foodAmount').value.trim(),
    kcal: $('#foodKcal').value ? nonNeg($('#foodKcal').value) : null,
    protein: $('#foodProtein').value ? nonNeg($('#foodProtein').value) : null,
    photo: pendingPhoto,
  });
  save();
  learnPhoto(pendingPhoto);   // 이름이 붙은 사진은 다음에 알아볼 예시가 된다
  setVision(null);
  resetMealForm();
  render();
});

$('#nowAdded').addEventListener('click', () => showTab('workouts'));
$('#workoutForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const n = Math.max(1, Number($('#exSets').value) || 1);
  const reps = nonNeg($('#exReps').value);
  const weight = $('#exWeight').value ? nonNeg($('#exWeight').value) : null;
  const minutes = null;                 // 시간은 세트 수로 추정 (카드에서 고칠 수 있다)
  const rest = validRest(Number($('#exRest').value)) ?? restFor($('#exName').value);
  const fromRows = (rows) => rows.map((x) => (isCardioSet(x)
    ? { ...cardioRow({ min: Number(x.min) > 0 ? nonNeg(x.min) : null, km: Number(x.km) > 0 ? nonNeg(x.km) : null, warmup: x.warmup }), done: false }
    : { ...copySet(x), weight: Number(x.weight) > 0 ? nonNeg(x.weight) : null, reps: nonNeg(x.reps) }));
  const main = {
    id: uid(),
    name: $('#exName').value.trim(),
    minutes,
    rest,
    sets: formUniform
      ? Array.from({ length: n }, () => ({ reps, weight, done: false }))
      : fromRows(perSet),
  };
  // 슈퍼세트로 같이 넣은 운동: 이름을 적은 것만, 처음부터 한 묶음으로
  // 슈퍼세트는 한 바퀴를 돌고 쉬므로 같이 넣은 운동도 같은 휴식
  const more = partners.filter((p) => p.name.trim()).map((p) => ({ id: uid(), name: p.name.trim(), minutes: null, rest, sets: fromRows(p.sets) }));
  if (more.length) {
    const ss = uid();
    [main, ...more].forEach((w) => { w.ss = ss; });
  }
  day().workouts.push(main, ...more);
  [main, ...more].forEach((w) => exOpen.add(w.id));   // 방금 넣은 운동은 펼쳐 둔다 (바로 기록하니까)
  // 직접 고른 부위는 이름에 붙여 기억한다 (MET과 같은 규칙). 짐작과 같으면 굳이 저장하지 않는다.
  if (partPick) setCustomPart(main.name, partPick === autoPart(main.name) ? null : partPick);
  partPick = null;
  partners = [];
  renderPartners();
  save();
  $('#exName').value = '';
  restTouched = false;
  $('#exRest').innerHTML = restOptions(restFor(''));
  perSetSpare = [];
  // 다음 운동은 다시 기본(세트별 표)으로
  formUniform = false;
  perSetTouched = false;
  perSet = defaultPerSet();
  $('#exSets').value = 3;
  render();
  // 탭을 안 옮긴다 — 처음에 여러 종목을 연달아 넣을 때 매번 "지금"을 다시 눌러야 해서 더 불편하다.
  // 넣은 것은 폼 아래 한 줄(#nowAdded)로 보여 주고, 누르면 운동 탭으로 간다.
});

// 사진을 누르면 크게 본다
document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-photo]');
  if (!img?.src) return;
  const box = $('#photoView');
  $('#photoViewImg').src = img.src;
  box.hidden = false;
});
$('#photoView').addEventListener('click', () => { $('#photoView').hidden = true; });

$('#exSheetClose').addEventListener('click', () => closeExSheet());
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-safety], [data-safety-snooze]');
  if (!b) return;
  const act = b.dataset.safety;
  if (b.dataset.safetySnooze) { const [kind, days] = b.dataset.safetySnooze.split(':'); snoozeSafety(kind, Number(days)); }
  else if (act === 'save') saveBackupNow();
  else if (act === 'import') { const f = $('#importFile'); f.value = ''; f.click(); }
  else if (act === 'persist') protectStorage({ ask: true });
  else if (act === 'install') $('#installBtn').click();
});
// toggle은 거품이 안 올라와서 잡는 단계(capture)에서 듣는다
document.addEventListener('toggle', (e) => {
  const id = e.target.dataset?.metaId;
  if (!id) return;
  if (e.target.open) exMetaOpen.add(id);
  else exMetaOpen.delete(id);
}, true);
$('#liftDetail').addEventListener('click', () => openExSheet(liftPick));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#photoView').hidden) $('#photoView').hidden = true;
  else if (layers.at(-1) === 'help') closeHelp();
  else if (layers.at(-1) === 'menu') closeMenu();
  else if (layers.at(-1) === 'timer') closeTimer();
  else if (layers.at(-1) === 'weight' || layers.at(-1) === 'lift') closeChartSheet(layers.at(-1));
  else if (layers.at(-1) === 'data') closeData();
  else if (layers.at(-1) === 'share') closeShare();
  else if (layers.at(-1) === 'onboard') closeOnboard();
  else if (layers.at(-1) === 'pick') closePicker();
  else if (layers.at(-1) === 'plate') closePlates();
  else if (layers.at(-1) === 'scan') closeScan();
  else if (layers.at(-1) === 'move') closeMove();
  else if (layers.at(-1) === 'ex') closeExSheet();
});
// 三 메뉴: 항목을 고르면 메뉴는 닫고 그 창을 연다 (밝기는 바로 바뀌는 게 보이게 메뉴를 그대로 둔다)
$('#menuBtn').addEventListener('click', openMenu);
$('#menuSheet').addEventListener('click', (e) => { if (e.target.closest('[data-menu-close]')) closeMenu(); });
$('#timerOpen').addEventListener('click', () => { menuTo('timer'); openTimer(); });
$('#weightOpen').addEventListener('click', () => { menuTo('weight'); openChartSheet('weight'); });
$('#liftOpen').addEventListener('click', () => { menuTo('lift'); openChartSheet('lift'); });
$('#dataOpen').addEventListener('click', () => { menuTo('data'); openData(); });
$('#weightClose').addEventListener('click', () => closeChartSheet('weight'));
$('#liftClose').addEventListener('click', () => closeChartSheet('lift'));
$('#dataClose').addEventListener('click', () => closeData());
$('#timerClose').addEventListener('click', () => closeTimer());
$('#helpBtn').addEventListener('click', () => { menuTo('help'); openHelp(); });
// 운동 고르기 (보기만 하는 창이라 저장·다시 그리기는 고른 뒤 이름 칸이 알아서 한다)
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ex-pick], [data-pick-tab], [data-pick-name]');
  if (!b) return;
  const ds = b.dataset;
  if (ds.exPick != null) openPicker(ds.exPick === 'main' ? 'main' : Number(ds.exPick));
  else if (ds.pickTab) {
    pickTab = ds.pickTab;
    $('#pickSearch').value = '';
    renderPicker();
    $('#pickList').scrollTop = 0;
  } else if (ds.pickName != null) pickExercise(ds.pickName);
});
$('#pickSearch').addEventListener('input', renderPicker);
// 다른 날로 옮기기
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-move-ex], [data-move-meal], [data-move-day]');
  if (!b) return;
  const ds = b.dataset;
  if (ds.moveEx) {
    const w = findWorkout(ds.moveEx);
    if (!w) return;
    const run = ssRunOf(w);                   // 슈퍼세트는 묶음째 (같이 한 운동이라)
    openMove({ from: currentDate, workouts: run.map((x) => x.id), meals: [],
      what: run.length > 1 ? `${run.map((x) => x.name).join(' · ')} (슈퍼세트)` : `${w.name} · ${workSets(w).length}세트` });
  } else if (ds.moveMeal) {
    const meal = day().meals.find((x) => x.id === ds.moveMeal);
    if (meal) openMove({ from: currentDate, workouts: [], meals: [meal.id], what: `${meal.type} · ${meal.name}` });
  } else if (ds.moveDay) {
    const d = state.days[ds.moveDay];
    if (d?.workouts.length) openMove({ from: ds.moveDay, workouts: d.workouts.map((x) => x.id), meals: [], whole: true, what: `운동 ${d.workouts.length}종` });
  }
});
$('#moveClose').addEventListener('click', () => closeMove());
$('#moveBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-move-to]');
  if (!b) return;
  const to = b.dataset.moveTo === 'pick' ? document.getElementById('moveDate')?.value : b.dataset.moveTo;
  const whole = moving?.whole;
  // 달력에서 하루치를 옮겼으면 달력이 옮겨 간 날을 보여 준다
  if (moveItems(to) && whole) { calMonth = to.slice(0, 7); calPick = to; renderCalendar(); }
});
// 원판 계산기
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-plates]');
  if (b) openPlates(b.dataset.plates);
});
$('#plateClose').addEventListener('click', () => closePlates());
$('#plateBody').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const ds = b.dataset;
  if (ds.plateStep) {
    const step = Number(state.profile.weightStep) || 2.5;
    plateKg = Math.max(0, Math.round((plateKg + step * Number(ds.plateStep)) * 100) / 100);
    document.getElementById('plateKg').value = plateKg;
    document.getElementById('plateResult').innerHTML = plateResultHtml();
  } else if (ds.plateBar) {
    setPlateCfg({ bar: Number(ds.plateBar) });
  } else if (ds.plateSize) {
    const p = Number(ds.plateSize);
    const sizes = plateCfg().sizes;
    const next = sizes.includes(p) ? sizes.filter((x) => x !== p) : [...sizes, p];
    if (next.length) setPlateCfg({ sizes: PLATE_SIZES.filter((x) => next.includes(x)) });   // 하나는 남긴다
  }
});
$('#plateBody').addEventListener('input', (e) => {
  if (e.target.id !== 'plateKg') return;
  plateKg = Math.max(0, Number(e.target.value) || 0);
  document.getElementById('plateResult').innerHTML = plateResultHtml();       // 치는 칸은 그대로 두고 결과만
});
// 폼: 워밍업 자동 — 1세트(첫 본 세트) 무게로 짜서 표 맨 앞에. 이미 있던 워밍업은 바꾼다.
$('#warmupAuto').addEventListener('click', () => {
  const name = $('#exName').value.trim();
  const work = perSet.filter((s) => !s.warmup);
  const ramp = warmupRamp(name, work[0]?.weight);
  if (!ramp.length) {
    $('#exHint').innerHTML = '1세트 무게를 먼저 적어 주세요. 그 무게를 보고 워밍업을 짜요.';
    return;
  }
  perSet = [...ramp, ...work];
  perSetSpare = [];
  perSetTouched = true;
  $('#exSets').value = perSet.length;
  renderPerSet();
  resizePartners();
});
$('#pickClose').addEventListener('click', () => closePicker());
$('#helpClose').addEventListener('click', () => closeHelp());
$('#helpBody').addEventListener('click', (e) => {
  if (!e.target.closest('[data-onboard-open]')) return;
  // 도움말이 쓰던 history 칸을 안내 창이 이어 쓴다. 닫으며 back()을 부르고 바로 열면 back이 늦게 돌아
  // 새 칸을 지워서 다음 뒤로가기에 앱이 꺼진다(menuTo와 같은 이유).
  $('#helpSheet').hidden = true;
  const at = layers.indexOf('help');
  if (at >= 0) {
    layers[at] = 'onboard';
    try { history.replaceState({ layer: 'onboard' }, ''); } catch { /* file:// 등 */ }
  }
  openOnboard(0);
});
$('#onboardClose').addEventListener('click', () => closeOnboard());
$('#onboardBody').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const ds = b.dataset;
  if (ds.obGoal) {
    state.profile.goalMode = ds.obGoal;
    onboardStep = 1;
  } else if (ds.obStep) {
    onboardStep = Number(ds.obStep);
  } else if (ds.obSex) {
    state.profile.body = { ...(state.profile.body || {}), sex: ds.obSex };
  } else if ('obInfo' in ds) {
    const num = (id) => { const v = Number($(id).value); return v > 0 ? v : null; };
    const age = num('#obAge'), height = num('#obHeight'), weight = num('#obWeight');
    state.profile.body = { ...(state.profile.body || {}), ...(age ? { age } : {}), ...(height ? { height } : {}) };
    if (weight) { day().weight = weight; state.profile.weight = weight; }
    onboardStep = 2;
  } else if (ds.obProgram) {
    applyProgram(ds.obProgram);
    finishOnboard();
    return;
  } else if ('obDone' in ds) {
    finishOnboard();
    return;
  }
  save();
  renderOnboard();
});

document.addEventListener('click', (e) => {
  const t = e.target.closest('button, .history-day');
  if (!t) return;
  const ds = t.dataset;
  if (ds.delMeal) {
    const meal = day().meals.find((m) => m.id === ds.delMeal);
    if (!confirm(`'${meal?.name ?? '이 기록'}'을(를) 삭제할까요?`)) return;
    pushUndo(`'${meal?.name ?? '기록'}' 삭제함`);
    day().meals = day().meals.filter((m) => m.id !== ds.delMeal);
    markDeleted(ds.delMeal);
    if (meal?.photo && !photoStillUsed(meal.photo, ds.delMeal)) photosToDrop.push(meal.photo);   // 되돌리기 시간이 지나면 지운다
  } else if (ds.delWorkout) {
    const w = findWorkout(ds.delWorkout);
    if (!w || !confirm('이 운동을 삭제할까요?')) return;
    pushUndo(`'${w?.name ?? '운동'}' 삭제함`);
    day().workouts = day().workouts.filter((x) => x.id !== ds.delWorkout);
    ssNormalize();
    markDeleted(ds.delWorkout);
  } else if (ds.toggle) {
    const [id, i] = ds.toggle.split(':');
    const set = findWorkout(id)?.sets[i];
    if (!set) return;
    set.done = !set.done;
    set.doneAt = set.done ? Date.now() : null;   // 세트 사이 쉰 시간을 재는 기준
    const w = findWorkout(id);
    if (set.done && !ssMoreInRound(w, Number(i))) restAfter(w);   // 세트를 끝냈으니 그 운동의 휴식 (슈퍼세트는 한 바퀴 뒤에)
    else if (set.done) stopRest();
  } else if (ds.step) {
    const [id, i, field, dir] = ds.step.split(':');
    const set = findWorkout(id)?.sets[i];
    if (!set) return;
    const next = (Number(set[field]) || 0) + fieldStep(field) * Number(dir);
    set[field] = next > 0 ? Math.round(next * 100) / 100 : (field === 'reps' ? 0 : null);
  } else if (ds.copyDay) {
    const src = state.days[ds.copyDay];
    if (!src?.workouts.length) return;
    if (!confirm(`${fmtDate(ds.copyDay)} 운동 ${src.workouts.length}종을 ${fmtDate(currentDate)}로 불러올까요?`)) return;
    const ss = ssRemap();
    src.workouts.forEach((w) => day().workouts.push({
      id: uid(), name: w.name, minutes: w.minutes, ...(w.ss ? { ss: ss(w.ss) } : {}),
      sets: w.sets.map(copySet),
    }));
    if (src.split && !day().split) day().split = src.split;   // 그 날이 무슨 분할이었는지도 따라온다
    showTab('workouts');
  } else if (ds.setPlan) {
    day().plan = ds.setPlan;
  } else if (ds.clearPlan) {
    day().plan = null;
  } else if (ds.planAdd) {
    const [name, sets] = ds.planAdd.split(':');
    const reps = routineOf(day().plan)?.find((i) => metKey(i?.name) === metKey(name))?.reps || 10;
    day().workouts.push({ id: uid(), name, minutes: null, sets: setsLikeLast(name, sets, reps, { progress: true }) });
  } else if (ds.loadRoutine) {
    loadRoutineByName(ds.loadRoutine);
    return;                          // loadRoutineByName이 알아서 저장·렌더링한다
  } else if (ds.delRoutine) {
    if (!confirm(`'${ds.delRoutine}' 루틴을 지울까요?`)) return;
    pushUndo(`루틴 '${ds.delRoutine}' 삭제함`);
    delete state.profile.routines[ds.delRoutine];
  } else if (t.id === 'saveRoutineBtn') {
    saveRoutine();
    return;
  } else if (ds.partPick) {
    partPick = ds.partPick;
    renderPartPick();
    if (!perSetTouched) updateExHint();   // 유산소를 고르면 표가 시간·거리로 (그 반대도)
    return;                          // 폼에서 고른 것일 뿐, 저장은 운동을 넣을 때
  } else if (ds.setPart) {
    setCustomPart(ds.setPart, customPart(ds.setPart) === ds.part ? null : ds.part);   // 같은 걸 또 누르면 자동으로 되돌림
  } else if (ds.exOpen) {
    if (exOpen.has(ds.exOpen)) exOpen.delete(ds.exOpen);
    else exOpen.add(ds.exOpen);
    renderWorkouts();
    return;                          // 기록이 안 바뀌었으니 저장하지 않는다
  } else if (ds.move) {
    const [id, dir] = ds.move.split(':');
    const list = day().workouts;
    const i = list.findIndex((w) => w.id === id);
    const j = i + Number(dir);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    ssNormalize(list);
  } else if (ds.water) {
    const cups = Math.max(0, (Number(day().water) || 0) + Number(ds.water));
    day().water = cups || null;
  } else if (ds.range) {
    range = Number(ds.range);
    syncRangeSeg();
    renderHistory();
    return;
  } else if (ds.copyMeals) {
    // 기록 탭 달력의 "↩ 오늘 식단으로 불러오기" (식단 탭의 "그대로 불러오기"는 지웠다 — 사용자)
    const src = state.days[ds.copyMeals];
    if (!src?.meals.length) return;
    if (!confirm(`${fmtDate(ds.copyMeals)} 식단 ${src.meals.length}개를 ${fmtDate(currentDate)}로 불러올까요?`)) return;
    src.meals.forEach((m) => day().meals.push({ ...m, id: uid() }));
    showTab('meals');
  } else if (ds.saveMealSet) {
    if (!saveMealSet(ds.saveMealSet)) return;
  } else if (ds.useMealSet) {
    if (!useMealSet(ds.useMealSet)) return;
  } else if (ds.delMealSet) {
    const set = mealSets().find((s) => s.id === ds.delMealSet);
    if (!set || !confirm(`끼니 세트 '${set.name}'을(를) 지울까요? 이미 넣은 식단은 그대로예요.`)) return;
    pushUndo(`세트 '${set.name}' 삭제함`);
    state.profile.mealSets = mealSets().filter((s) => s.id !== ds.delMealSet);
  } else if (ds.delFood) {
    if (!confirm(`등록한 음식 '${ds.delFood}'을(를) 지울까요?`)) return;
    pushUndo(`등록 음식 '${ds.delFood}' 삭제함`);
    delete state.profile.foods[ds.delFood];
  } else if (t.id === 'rememberFood') {
    rememberFood($('#foodName').value, $('#foodAmount').value, Number($('#foodKcal').value), Number($('#foodProtein').value));
    kcalTouched = false;
    updateMealHint();
    renderMyFoods();
    return;
  } else if ('splitSetup' in ds) {
    const cur = splitCfg();
    splitEdit = cur ? { days: [...cur.days], rest: [...(cur.rest || [])] } : { days: [...SPLIT_PRESETS[3]], rest: [0] };
    renderSplit();
    return;
  } else if (ds.splitN) {
    const n = Number(ds.splitN);
    if (!splitEdit) return;
    splitEdit.days = Array.from({ length: n }, (_, i) => splitEdit.days[i] && splitEdit.days.length === n ? splitEdit.days[i] : SPLIT_PRESETS[n][i]);
    renderSplit();
    return;
  } else if (ds.splitRest) {
    if (!splitEdit) return;
    const w = Number(ds.splitRest);
    splitEdit.rest = splitEdit.rest.includes(w) ? splitEdit.rest.filter((x) => x !== w) : [...splitEdit.rest, w];
    renderSplit();
    return;
  } else if ('splitSave' in ds) {
    if (!splitEdit) return;
    const days = splitEdit.days.map((x) => String(x).trim()).filter(Boolean);
    // 같은 이름이 둘이면 순서를 못 따라가서 뒤에 번호를 붙인다
    const seen = new Map();
    state.profile.split = { days: days.map((x) => { const n = (seen.get(x) || 0) + 1; seen.set(x, n); return n > 1 ? `${x} ${n}` : x; }), rest: [...splitEdit.rest].sort() };
    splitEdit = null;
  } else if ('splitCancel' in ds) {
    splitEdit = null;
    renderSplit();
    return;
  } else if ('splitClear' in ds) {
    if (!confirm('분할을 안 쓸까요? 지난 기록은 그대로예요.')) return;
    state.profile.split = null;
    splitEdit = null;
  } else if (ds.splitPick) {
    day().split = ds.splitPick;           // 운동 전에 오늘 할 운동을 적어 둔다
    splitPickOpen = false;
  } else if ('splitChange' in ds) {
    splitPickOpen = !splitPickOpen;
    renderSplit();
    return;
  } else if (ds.splitStart) {
    startFromLast(ds.splitStart);
  } else if (ds.splitRoutine) {
    if (!startFromRoutine(ds.splitRoutine)) return;
  } else if (ds.splitOwn) {
    day().split = ds.splitOwn;
    save();
    render();
    showTab('now');              // 운동 이름 칸은 "지금" 탭에 있다
    $('#exName').focus();
    return;
  } else if ('restAnyway' in ds) {
    restAnyway = currentDate;
    renderSplit();
    return;
  } else if (ds.ssLink) {
    const [a, b] = ds.ssLink.split(':');
    ssToggle(a, b);
  } else if (ds.rir) {
    const [id, i, v] = ds.rir.split(':');
    const set = findWorkout(id)?.sets[i];
    if (!set) return;
    if (rirOf(set) === Number(v)) delete set.rir;   // 같은 걸 또 누르면 지운다
    else set.rir = Number(v);
  } else if (ds.dropAdd) {
    let w, set;
    if (ds.dropAdd === 'last') {
      const last = lastDoneSet();
      w = last?.w;
      set = last?.s;
    } else {
      const [id, at] = ds.dropAdd.split(':');
      w = findWorkout(id);
      set = w?.sets[at != null ? Number(at) : dropTarget(w)];
    }
    if (!set) return;
    set.drops = [...dropsOf(set), nextDrop(segsOf(set).at(-1), w.name)];
    // 세트를 완료하고 나서 드롭을 이어 했으면 쉬는 시간은 드롭이 끝난 지금부터다
    if (set.done) { set.doneAt = Date.now(); restAfter(w); }
  } else if (ds.dropDel) {
    const [id, i, k] = ds.dropDel.split(':');
    const set = findWorkout(id)?.sets[i];
    if (!set) return;
    const drops = dropsOf(set);
    drops.splice(Number(k), 1);
    if (drops.length) set.drops = drops;
    else delete set.drops;
  } else if (ds.addWarmup) {
    const w = findWorkout(ds.addWarmup);
    if (!w) return;
    const at = w.sets.filter((x) => x.warmup).length;   // 워밍업 끝, 본 세트 바로 앞에
    const ramp = at ? [] : warmupRamp(w.name, workSets(w)[0]?.weight);
    if (ramp.length) w.sets.splice(0, 0, ...ramp.map((x) => ({ ...x, done: false })));   // 처음이면 한 번에 짠다
    else w.sets.splice(at, 0, nextWarmup(w));
  } else if (ds.addSet) {
    const w = findWorkout(ds.addSet);
    if (!w) return;
    const { warmup, ...last } = copySet(w.sets[w.sets.length - 1] || { reps: 10, weight: null });
    w.sets.push(last);
  } else if (ds.delSet) {
    const [id, i] = ds.delSet.split(':');
    const w = findWorkout(id);
    if (!w) return;
    if (w.sets.length > 1) {
      pushUndo(`${w.name} ${Number(i) + 1}세트 삭제함`);
      w.sets.splice(Number(i), 1);
    } else if (confirm('마지막 세트예요. 이 운동을 삭제할까요?')) {
      pushUndo(`'${w.name}' 삭제함`);
      day().workouts = day().workouts.filter((x) => x.id !== id);
      ssNormalize();
      markDeleted(id);
    } else {
      return;
    }
  } else if (ds.resetMet) {
    setCustomMet(ds.resetMet, 0);
  } else if (ds.volGoalAvg) {
    (state.profile.volGoals ??= {})[volPart] = Number(ds.volGoalAvg);
    save();
    renderVolumeChart();
    return;
  } else if (ds.exDetail) {
    openExSheet(ds.exDetail);
    return;                        // 보기만 하는 거라 저장할 것도, 다시 그릴 것도 없다
  } else if (ds.cal) {
    calPick = ds.cal;              // 달력에서 날짜를 누르면 그 날 운동을 아래에 펼친다 (보기만)
    renderCalendar();
    return;
  } else if (ds.calNav) {
    const n = Number(ds.calNav);
    calMonth = n ? shiftMonth(calMonth ?? currentDate.slice(0, 7), n) : todayStr().slice(0, 7);
    calPick = null;
    renderCalendar();
    return;
  } else if ('calSearch' in ds) {
    calSearchOpen = !calSearchOpen;
    if (!calSearchOpen) $('#historySearch').value = '';
    renderCalendar();
    if (calSearchOpen) $('#historySearch').focus();
    return;
  } else if (ds.calGo) {
    calMonth = ds.calGo.slice(0, 7);   // 검색 결과를 누르면 달력이 그 날로
    calPick = ds.calGo;
    renderCalendar();
    $('#calDetail').scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
    return;
  } else if (ds.restNow) {
    // 세트 완료를 안 눌러도 쉬는 시간을 잴 수 있게. 이 운동이 "끄기"면 기본 휴식으로
    startRest(restOf(findWorkout(ds.restNow)) || Number(state.profile.restSec) || DEFAULT_PROFILE.restSec);
    return;
  } else if (ds.goto) {
    closeExSheet();                // 상세에서 날짜를 눌렀으면 상세는 닫고 그 날로 간다
    currentDate = ds.goto;
    const g = state.days[ds.goto];
    showTab(!g?.workouts.length && g?.meals.length ? 'meals' : 'workouts');
  } else {
    return;
  }
  save();
  render();
});

document.addEventListener('change', (e) => {
  const ds = e.target.dataset;
  if (ds.exNote) {
    const w = findWorkout(ds.exNote);
    if (!w) return;
    w.note = e.target.value.trim() || null;
  } else if (ds.minutes) {
    const w = findWorkout(ds.minutes);
    if (!w) return;
    const v = Number(e.target.value);
    w.minutes = v > 0 ? v : null;
  } else if (ds.restSel) {
    const w = findWorkout(ds.restSel);
    if (!w) return;
    w.rest = validRest(Number(e.target.value)) ?? null;   // 다음에 이 운동을 넣을 때도 이 값으로 (restFor)
  } else if (ds.met) {
    const v = Number(e.target.value);
    setCustomMet(ds.met, v > 0 ? Math.min(20, Math.max(1, v)) : 0);   // 0이면 자동 추정으로 복귀
  } else if (ds.dropEdit) {
    const [id, i, k, field] = ds.dropEdit.split(':');
    const d = dropsOf(findWorkout(id)?.sets[i])[Number(k)];
    if (!d || (field !== 'weight' && field !== 'reps')) return;
    const v = e.target.value;
    d[field] = v === '' ? (field === 'reps' ? 0 : null) : Math.max(0, Number(v) || 0);
  } else if (ds.edit) {
    const [id, i, field] = ds.edit.split(':');
    const set = findWorkout(id)?.sets[i];
    if (!set) return;
    const v = e.target.value;
    // number 입력의 min은 폼을 제출할 때만 걸린다. 직접 "-50"을 쳐 넣을 수 있어서 여기서 막는다.
    set[field] = v === '' ? null : Math.max(0, Number(v) || 0);
  } else {
    return;
  }
  save();
  // change는 포커스가 빠지는 도중에 오기도 해서, 바로 다시 그리면 브라우저가 에러를 낸다. 한 틱 미룬다.
  setTimeout(refreshTotals, 0);
});

// ---------- 백업 ----------
function downloadJson(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);   // 바로 해제하면 브라우저가 받다 말 수 있다
}

$('#exportBtn').addEventListener('click', () => { downloadJson(state, `fitness-log-${todayStr()}.json`); markBackup(); });

// 사진까지 한 파일로. 사진은 기기에만 있어서 이걸로만 다른 기기에 옮길 수 있다.
$('#exportPhotoBtn').addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  btn.textContent = '사진 모으는 중…';
  try {
    const photos = await collectPhotos();
    const n = Object.keys(photos).length;
    if (!n && !confirm('옮길 사진이 없어요. 그래도 내보낼까요?')) return;
    downloadJson({ ...state, photos }, `fitness-log-사진포함-${todayStr()}.json`);
    markBackup();
    if (n) alert(`사진 ${n}장을 함께 담았어요.`);
  } catch (err) {
    alert(`사진을 담지 못했어요. ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '사진까지 내보내기';
  }
});

$('#prunePhotoBtn').addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  try {
    const n = await prunePhotos();
    alert(n ? `쓰지 않는 사진 ${n}장을 정리했어요.` : '정리할 사진이 없어요.');
  } catch {
    alert('사진을 정리하지 못했어요.');
  }
  btn.disabled = false;
});

$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  // 같은 파일을 다시 고를 수 있으려면 값을 먼저 비워야 한다.
  // (끝에서 비우면 취소로 빠져나갈 때 안 비워져서 두 번째 선택이 먹통이 된다)
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.days) throw new Error('형식 오류');
    if (!confirm('가져온 기록을 지금 기록과 합칠까요?\n(같은 날에 적은 것도 양쪽 다 남습니다)')) return;
    pushUndo('백업 가져오기 실행함');
    // 덮어쓰지 않고 항목 단위로 합친다. 휴대폰↔PC를 파일로 주고받아도 기록이 사라지지 않게.
    const changed = mergeState(data);
    save();
    seedStamps();
    applyTheme();
    render();
    const pics = await restorePhotos(data.photos);   // 사진이 들어있는 백업이면 같이 복원
    if (pics) render();
    alert([
      changed ? `${changed}일치를 합쳤어요.` : '가져온 파일에 새로운 내용이 없어요.',
      pics ? `사진 ${pics}장도 가져왔어요.` : '',
    ].filter(Boolean).join('\n'));
  } catch {
    alert('올바른 백업 파일이 아니에요.');
  }
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js');
}

// 홈 화면에 설치할 수 있으면 버튼을 띄운다. (https로 띄워야 뜬다)
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('#installBtn').hidden = false;
  renderSafety();
});
$('#installBtn').addEventListener('click', async () => {
  closeMenu();
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('#installBtn').hidden = true;
});
window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; installPrompt = null; renderSafety(); });

// 미뤄둔 저장은 탭을 벗어나거나 닫기 전에 반드시 반영한다
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);
window.addEventListener('beforeunload', flushSave);

applyTheme();
seedStamps();
$('#mealType').value = defaultMealType();
render();
restoreUi();
protectStorage();
initSync();
if (needsOnboarding()) openOnboard(0);
