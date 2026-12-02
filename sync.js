// 기기 간 동기화. 서버가 없어서 파일을 주고받는 방식이 기본이다.
//  ① 파일 자동 저장 — 클라우드 드라이브 폴더의 파일 하나에 자동으로 써 둔다 (PC, 토큰 불필요)
//  ② 휴대폰은 내보내기/공유 → 드라이브에 올리고, 가져오기로 합친다 (토큰 불필요)
//  ③ GitHub Gist — 토큰이 필요해서 기본에서 내렸다. 자동 동기화를 원할 때만 쓴다.
// 셋 다 아래 mergeState()로 항목 단위 병합을 한다.
//  ④ 구글 드라이브(Claude 연결) — 동기화가 아니라 내보내기 전용. Claude가 읽을 정리 문서와 기록 파일을 자동으로 덮어쓴다.
//
// ⚠️ 토큰은 state가 아니라 별도 키(SYNC_KEY)에 둔다. 백업 JSON 내보내기에 절대 섞이지 않게 하기 위함.
const SYNC_KEY = 'fitness-log-sync';
const GIST_FILE = 'fitness-log.json';
const AUTO_SAVE_DELAY = 2000;
const AUTO_SYNC_MS = 5 * 60 * 1000;   // 앱을 열어둔 동안 이 간격으로 한 번씩 맞춘다
const AFTER_EDIT_MS = 45 * 1000;      // 기록을 고친 뒤 이만큼 잠잠하면 올린다
const RETURN_GAP_MS = 2 * 60 * 1000;  // 앱으로 돌아왔을 때 마지막 동기화가 이보다 오래됐으면 맞춘다

let sync = { token: '', gistId: '', lastGist: 0, lastFile: 0, driveUrl: '', driveKey: '', lastDrive: 0, driveDoc: '', driveSig: '' };
let fileHandle = null;
let autoSaveTimer = null;
let syncMsg = '';
let fileBlocked = false;  // 파일에 못 쓰고 있는 상태 (권한이 풀림 등)
let advOpen = false;      // 'GitHub Gist' 섹션을 펼쳐 뒀는지 (다시 그려도 유지)

function loadSync() {
  try {
    sync = { ...sync, ...(JSON.parse(localStorage.getItem(SYNC_KEY)) || {}) };
  } catch { /* 값이 깨졌으면 기본값으로 */ }
}
function saveSync() {
  localStorage.setItem(SYNC_KEY, JSON.stringify(sync));
}

// ---------- 병합 ----------
// 날짜 통째로 덮으면 "집 PC에서 점심, 휴대폰에서 저녁"을 적었을 때 한쪽이 사라진다.
// 그래서 식단·운동은 id 기준으로 합치고, 지운 항목은 day.deleted에 남겨 삭제도 따라가게 한다.
function mergeList(mine, theirs, theirsNewer, deleted) {
  const map = new Map(mine.map((x) => [x.id, x]));
  theirs.forEach((x) => {
    if (!map.has(x.id) || theirsNewer) map.set(x.id, x);   // 없던 건 추가, 겹치면 최근 쪽
  });
  return [...map.values()].filter((x) => !deleted.has(x.id));
}

// 넘어온 날짜 하나를 안전한 모양으로 고친다. 손상된 파일이 그대로 저장되면 앱이 안 열린다.
// 숫자 칸: 숫자로 읽히면 숫자, 아니면 비움. 숫자 칸 값은 화면의 <input value="…">에 그대로 들어가서,
// 망가진(또는 일부러 만든) 파일의 '"><img …>' 같은 글자가 화면에 코드로 들어갔다(테스트에서 실제로 돌았다).
function safeNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
function numFields(o, keys) {
  const out = { ...o };
  for (const k of keys) if (k in out) out[k] = safeNum(out[k]);
  return out;
}
// id는 data-… 속성에 그대로 들어간다 — 앱이 만드는 id(uid: 영문·숫자)에 없는 글자는 바꾼다 (양쪽 기기가 똑같이 바꾸니 합치기엔 지장 없다)
// 사진 속 음식 상자 [x, y, w, h] (사진 기준 0~1). 모양이 다르면 키를 빼서 화면·크롭이 안 깨지게
function okBox(b) {
  return Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
}
function safeId(id) {
  return String(id).replace(/[^\w-]/g, '_');
}
function safeSet(s) {
  const out = numFields(s, ['weight', 'reps', 'min', 'km', 'rir', 'doneAt']);
  if ('drops' in out) {
    const drops = Array.isArray(out.drops) ? out.drops.filter((x) => x && typeof x === 'object').map((x) => numFields(x, ['weight', 'reps'])) : [];
    if (drops.length) out.drops = drops;
    else delete out.drops;
  }
  return out;
}
function safeDay(d) {
  const str = (v) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
  return {
    ...numFields(d, ['weight', 'fat', 'muscle', 'waist', 'water', 'sessionMin', 'sessionStart', 'updatedAt']),
    meals: Array.isArray(d.meals) ? d.meals.filter((x) => x && typeof x === 'object' && x.id)
      .map((x) => ({ ...numFields(x, ['kcal', 'protein']), id: safeId(x.id), name: str(x.name), ...('type' in x ? { type: str(x.type) } : {}), ...('amount' in x ? { amount: str(x.amount) } : {}), ...('box' in x && !okBox(x.box) ? { box: undefined } : {}) })) : [],
    // 세트 목록 안의 null 하나가 모든 탭을 멈추게 했다(새로고침해도 그대로) — 객체가 아닌 세트는 버린다
    workouts: Array.isArray(d.workouts) ? d.workouts.filter((x) => x && typeof x === 'object' && x.id && Array.isArray(x.sets))
      .map((x) => ({ ...numFields(x, ['rest', 'minutes']), id: safeId(x.id), name: str(x.name), sets: x.sets.filter((s) => s && typeof s === 'object').map(safeSet) })) : [],
    note: typeof d.note === 'string' ? d.note : '',
    ...('split' in d ? { split: d.split === null || d.split === undefined ? null : str(d.split) } : {}),
    ...('plan' in d ? { plan: d.plan === null || d.plan === undefined ? null : str(d.plan) } : {}),
    ...('bodyPhotos' in d ? { bodyPhotos: Array.isArray(d.bodyPhotos) ? d.bodyPhotos.filter((x) => x && typeof x.id === 'string') : [] } : {}),   // 사진 id는 IndexedDB 키라 바꾸지 않는다(화면엔 esc로 들어간다)
    ...(Array.isArray(d.deleted) && d.deleted.length ? { deleted: d.deleted.map(safeId) } : {}),
    // 운동 시간: 하루(1,440분)를 넘는 값, 하루 넘게 켜져 있던 타이머는 "끝내기"를 잊은 흔적이라 버린다
    ...(Number(d.sessionMin) > 1440 ? { sessionMin: null } : {}),
    ...(Number(d.sessionStart) > 0 && Date.now() - Number(d.sessionStart) > 86400000 ? { sessionStart: null } : {}),
  };
}

function mergeDay(mine, theirs) {
  const deleted = new Set([...(mine.deleted || []), ...(theirs.deleted || [])]);
  const theirsNewer = (theirs.updatedAt || 0) > (mine.updatedAt || 0);
  const newer = theirsNewer ? theirs : mine;
  return {
    ...mine,
    ...newer,                       // note·체중처럼 값이 하나뿐인 건 최근에 고친 쪽
    meals: mergeList(mine.meals || [], theirs.meals || [], theirsNewer, deleted),
    workouts: mergeList(mine.workouts || [], theirs.workouts || [], theirsNewer, deleted),
    // 눈바디 사진도 id로 합친다 (집에서 찍은 것, 헬스장에서 찍은 것 둘 다 남게)
    ...(mine.bodyPhotos?.length || theirs.bodyPhotos?.length
      ? { bodyPhotos: mergeList(mine.bodyPhotos || [], theirs.bodyPhotos || [], theirsNewer, deleted) } : {}),
    // 빈 deleted를 굳이 넣으면 내용이 같은 날도 "바뀜"으로 보여서,
    // 동기화할 때마다 모든 날의 수정시각이 밀리고 상대 기기의 최신 메모를 덮어쓴다.
    ...(deleted.size ? { deleted: [...deleted] } : {}),
    updatedAt: Math.max(mine.updatedAt || 0, theirs.updatedAt || 0),
  };
}

// 새 기기에서 만든 profile(처음 설정·밝기 정도만 만진 것)은 "임시"다(load()가 빈 기기에서 provisional을 붙인다).
// 이미 쓰던 기기의 profile과 합칠 때 수정 시각만 보면 방금 만진 새 기기가 이겨서 루틴·직접 정한 MET·부위·
// 끼니 세트가 통째로 사라진다(반대로 새 기기 파일을 쓰던 기기가 가져와도 마찬가지). 기록이 일주일치 쌓이면 그 기기도 "쓰던 기기".
const SETTLED_DAYS = 7;
function profileSettled(profile, days) {
  if (!profile?.provisional) return true;
  return Object.values(days || {}).filter((d) => d && typeof d === 'object' && !isEmptyDay(safeDay(d))).length >= SETTLED_DAYS;
}

function mergeState(remote) {
  if (!remote || typeof remote !== 'object' || !remote.days) throw new Error('형식 오류');
  // profile을 누가 가질지는 날짜를 합치기 전에 정한다 (합치고 나면 새 기기에도 기록이 생겨 "쓰던 기기"처럼 보인다)
  const hasProfile = !!remote.profile && typeof remote.profile === 'object';
  const mineSettled = profileSettled(state.profile, state.days);
  const theirsSettled = hasProfile && profileSettled(remote.profile, remote.days);
  let changed = 0;
  for (const [date, rd] of Object.entries(remote.days)) {
    if (!rd || typeof rd !== 'object') continue;
    const safe = safeDay(rd);
    const mine = state.days[date];
    if (!mine) {
      state.days[date] = safe;
      changed += 1;
      continue;
    }
    const before = JSON.stringify(mine);
    const merged = mergeDay(safeDay(mine), safe);
    if (JSON.stringify(merged) !== before) {
      state.days[date] = merged;
      changed += 1;
    }
  }
  if (hasProfile) {
    // 한쪽만 임시(새 기기)면 쓰던 쪽이 이긴다. 둘 다 같은 처지면 예전처럼 최근에 고친 쪽.
    const newer = (remote.profile.updatedAt || 0) > (state.profile.updatedAt || 0);
    const take = mineSettled !== theirsSettled ? theirsSettled : newer;
    if (take) state.profile = migrateProfile({ ...DEFAULT_PROFILE, ...remote.profile });   // 예전 모양의 profile일 수도 있다
  }
  return changed;
}

function afterMerge(changed, where) {
  save();
  seedStamps();
  applyTheme();
  render();
  toastSync(changed ? `${where}에서 ${changed}일치를 가져왔어요.` : `${where}와 이미 같아요.`);
}
function toastSync(msg) {
  syncMsg = msg;
  renderSync();
  setTimeout(() => { if (syncMsg === msg) { syncMsg = ''; renderSync(); } }, 6000);
}

// ---------- ① GitHub Gist ----------
async function gistFetch(path, options = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${sync.token}`,
      Accept: 'application/vnd.github+json',
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) throw new Error('토큰이 잘못됐거나 만료됐어요.');
  if (res.status === 404) throw new Error('Gist를 찾을 수 없어요. 연결을 해제하고 다시 연결해 주세요.');
  if (!res.ok) throw new Error(`GitHub 오류 (${res.status})`);
  return res.json();
}

async function gistPush() {
  const body = { files: { [GIST_FILE]: { content: JSON.stringify(state) } } };
  if (sync.gistId) {
    await gistFetch(`/gists/${sync.gistId}`, { method: 'PATCH', body: JSON.stringify(body) });
  } else {
    const made = await gistFetch('/gists', {
      method: 'POST',
      body: JSON.stringify({ ...body, description: '식단·운동 기록 백업', public: false }),
    });
    sync.gistId = made.id;
  }
  sync.lastGist = Date.now();
  saveSync();
}

async function gistPull() {
  if (!sync.gistId) return 0;
  const g = await gistFetch(`/gists/${sync.gistId}`);
  const f = g.files?.[GIST_FILE];
  if (!f) throw new Error('Gist에 기록 파일이 없어요.');
  // 큰 파일은 내용이 잘려 오므로 raw_url로 다시 받는다
  const text = f.truncated ? await (await fetch(f.raw_url)).text() : f.content;
  return mergeState(JSON.parse(text));
}

// 내려받아 합치고 → 다시 올린다. 양쪽 기기가 각각 눌러도 결국 같아진다.
// quiet: 자동으로 도는 경우. 바뀐 게 없으면 아무 말도 안 하고, 입력 중이면 미룬다.
let syncing = false;
async function gistSync({ quiet = false } = {}) {
  if (!sync.token || syncing) return;
  // 뭔가 치고 있는 중에 화면을 갈아엎으면 입력이 끊긴다
  if (quiet && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
  syncing = true;
  if (!quiet) setSyncBusy(true);
  try {
    const changed = await gistPull();
    await gistPush();
    if (quiet && !changed) {
      renderSync();              // 마지막 동기화 시각만 갱신
    } else {
      afterMerge(changed, 'GitHub');
    }
  } catch (err) {
    if (!quiet) toastSync(`${err.message}`);
  } finally {
    syncing = false;
    if (!quiet) setSyncBusy(false);
  }
}

// ---------- 자동 동기화 ----------
let autoSyncTimer = null;
let afterEditTimer = null;

function startAutoSync() {
  clearInterval(autoSyncTimer);
  if (!sync.token) return;
  autoSyncTimer = setInterval(() => {
    if (!document.hidden) gistSync({ quiet: true });
  }, AUTO_SYNC_MS);
}
// 기록을 고치면 잠잠해진 뒤 한 번 올린다 (app.js의 save()가 부른다)
function syncAfterEdit() {
  if (!sync.token) return;
  clearTimeout(afterEditTimer);
  afterEditTimer = setTimeout(() => gistSync({ quiet: true }), AFTER_EDIT_MS);
}
// 앱으로 돌아왔을 때, 다른 기기에서 적었을 수 있으니 한 번 맞춘다
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !sync.token) return;
  if (Date.now() - (sync.lastGist || 0) > RETURN_GAP_MS) gistSync({ quiet: true });
});

async function connectGist() {
  const token = prompt(
    'GitHub 개인 토큰을 붙여넣으세요.\n\n' +
    'github.com → Settings → Developer settings → Personal access tokens\n' +
    '→ Tokens (classic) → Generate new token → gist 권한만 체크\n\n' +
    '※ 토큰은 이 기기 브라우저에만 저장되고, 백업 JSON에는 들어가지 않아요.'
  );
  if (!token) return;
  sync.token = token.trim();
  saveSync();
  // 다른 기기에서 이미 만들어 둔 Gist가 있으면 그걸 쓴다
  if (!sync.gistId) {
    try {
      const list = await gistFetch('/gists?per_page=100');
      const found = list.find((g) => g.files?.[GIST_FILE]);
      if (found) sync.gistId = found.id;
      saveSync();
    } catch (err) {
      toastSync(`${err.message}`);
      return;
    }
  }
  gistSync();
  startAutoSync();
}

function disconnectGist() {
  if (!confirm('이 기기에서 GitHub 연결을 끊을까요?\n(Gist에 올라간 기록은 그대로 남습니다)')) return;
  sync = { ...sync, token: '', gistId: '', lastGist: 0 };
  saveSync();
  clearInterval(autoSyncTimer);
  clearTimeout(afterEditTimer);
  toastSync('연결을 해제했어요.');
}

// ---------- ④ 구글 드라이브 — Claude가 읽을 문서 ----------
// 앱에 구글 로그인을 직접 붙이면 휴대폰 브라우저에선 토큰이 1시간마다 풀리고, 다시 받으려면 팝업이 떠서 자동 저장이 끊긴다.
// 그래서 사용자가 자기 드라이브에 만든 Apps Script 웹 앱(tools/drive-apps-script.gs)으로 보낸다.
// 그쪽이 '운동 기록 (fitness-log)' 구글 문서(report.js의 recordText)와 fitness-log.json을 덮어쓴다.
// 주소·비밀번호는 토큰과 같은 취급 — state가 아니라 SYNC_KEY에만 둔다(백업 파일에 섞이지 않게).
const DRIVE_AFTER_EDIT_MS = 30 * 1000;
const DRIVE_URL_RE = /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/;
const DRIVE_BEACON_MAX = 60000;          // keepalive 요청은 64KB를 넘으면 브라우저가 거절한다
// 시간 제한이 없으면 주소가 죽었을 때 요청이 안 끝나고, driving 플래그가 잠겨 **다음 저장이 전부 막힌다**
// (휴대폰에서 "저장 중…"이 멈춘 채로 있었다). 배포를 다시 해서 /exec 주소가 바뀌면 흔히 이렇게 된다.
let DRIVE_TIMEOUT_MS = 20 * 1000;   // 테스트가 줄여서 쓴다
let driveTimer = null;
let driving = false;
let driveAgain = false;
let driveError = '';

// 보낼 내용이 지난번과 같은지. 오늘 날짜도 넣는다 — 문서의 "3일 전" 같은 말이 날마다 바뀌어서.
function driveSig() {
  const str = todayStr() + JSON.stringify(state);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${(h >>> 0).toString(36)}.${str.length.toString(36)}`;
}

// quiet: 저절로 도는 경우 — 토스트 없이 카드의 상태 줄만 바꾼다.
// leaving: 앱을 닫는 중 — 끝까지 보내도록 keepalive를 건다(작을 때만).
async function drivePush({ quiet = false, force = false, leaving = false } = {}) {
  if (!sync.driveUrl || !sync.driveKey) return false;
  if (driving) { driveAgain = true; return false; }
  if (typeof flushSave === 'function') flushSave();   // 미뤄 둔 저장(수정 시각 찍기)부터 — 앱을 닫는 순간에도
  const sig = driveSig();
  if (!force && sig === sync.driveSig && !driveError) return true;
  clearTimeout(driveTimer);
  driveTimer = null;
  driving = true;
  if (!quiet) setDriveBusy(true);
  try {
    const body = JSON.stringify({ key: sync.driveKey, text: recordText(), json: JSON.stringify(state) });
    const res = await fetch(sync.driveUrl, {
      method: 'POST',
      // application/json이면 브라우저가 사전 요청(OPTIONS)을 먼저 보내는데 Apps Script는 그걸 못 받는다
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      keepalive: leaving && new Blob([body]).size < DRIVE_BEACON_MAX,
      // 앱을 닫는 순간의 keepalive 요청은 중간에 끊으면 안 된다 (끊으면 그 저장이 날아간다)
      signal: !leaving && typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(DRIVE_TIMEOUT_MS) : undefined,
    });
    let out;
    try {
      out = await res.json();
    } catch {
      throw new Error('응답을 못 읽었어요. 웹 앱 주소와 배포 설정(액세스: 모든 사용자)을 확인해 주세요.');
    }
    if (!out?.ok) {
      throw new Error(out?.error === 'key' ? '비밀번호가 스크립트에 저장된 것과 달라요. 다시 연결해 주세요.'
        : out?.error === 'busy' ? '드라이브가 바빠요. 잠시 뒤 다시 저장할게요.' : '드라이브에 저장하지 못했어요.');
    }
    sync.lastDrive = Date.now();
    sync.driveSig = sig;
    if (typeof out.docUrl === 'string' && out.docUrl.startsWith('https://docs.google.com/')) sync.driveDoc = out.docUrl;
    saveSync();
    driveError = '';
    if (quiet) renderSync(); else toastSync('구글 드라이브에 저장했어요.');
    if (typeof renderSafety === 'function') renderSafety();   // 이 기기 밖 사본이 생겼다 (백업 알림)
    return true;
  } catch (err) {
    // 왜 안 됐는지를 갈라서 말한다 — "연결 실패" 한 마디로는 인터넷 문제인지 주소 문제인지 알 수가 없다
    driveError = driveFailText(err);
    if (quiet) renderSync(); else toastSync(`${driveError}`);
    return false;
  } finally {
    driving = false;
    if (!quiet) setDriveBusy(false);
    if (driveAgain) { driveAgain = false; driveAfterEdit(); }
  }
}
// 기록을 고치면 잠잠해진 뒤 한 번 보낸다 (app.js의 save()가 부른다)
function driveAfterEdit() {
  if (!sync.driveUrl) return;
  clearTimeout(driveTimer);
  driveTimer = setTimeout(() => { driveTimer = null; drivePush({ quiet: true }); }, DRIVE_AFTER_EDIT_MS);
}
// 앱을 닫거나 다른 앱으로 갈 때 밀린 걸 보내고, 돌아오면 못 보낸 게(인터넷이 끊겼거나 날이 바뀜) 있는지 본다.
// 숨겨진 뒤엔 타이머가 멈추다시피 해서 30초를 기다리면 안 간다.
document.addEventListener('visibilitychange', () => {
  if (!sync.driveUrl) return;
  drivePush({ quiet: true, leaving: document.hidden });
});
window.addEventListener('online', () => { if (sync.driveUrl) drivePush({ quiet: true }); });

async function connectDrive() {
  const url = (prompt('구글 Apps Script 웹 앱 주소를 붙여넣으세요.\n(…/exec 로 끝나는 주소 — 만드는 법은 三 메뉴 → 도움말의 "Claude 연결")', sync.driveUrl || '') || '').trim();
  if (!url) return;
  if (!DRIVE_URL_RE.test(url)) {
    toastSync('주소 모양이 달라요. https://script.google.com/macros/s/…/exec 이어야 해요.');
    return;
  }
  const key = (prompt('비밀번호를 정해 주세요 (4자 이상).\n처음 저장할 때 스크립트가 기억해요. 다른 기기에서도 같은 비밀번호를 넣으세요.\n※ 이 기기에만 저장되고 백업 파일에는 들어가지 않아요.') || '').trim();
  if (!key) return;
  if (key.length < 4) {
    toastSync('비밀번호는 4자 이상이어야 해요.');
    return;
  }
  sync = { ...sync, driveUrl: url, driveKey: key, driveSig: '', driveDoc: url === sync.driveUrl ? sync.driveDoc : '' };
  saveSync();
  driveError = '';
  await drivePush({ force: true });
}

function disconnectDrive() {
  if (!confirm('이 기기에서 구글 드라이브 연결을 끊을까요?\n(드라이브에 저장된 문서는 그대로 남습니다)')) return;
  clearTimeout(driveTimer);
  driveTimer = null;
  sync = { ...sync, driveUrl: '', driveKey: '', lastDrive: 0, driveDoc: '', driveSig: '' };
  driveError = '';
  saveSync();
  toastSync('구글 드라이브 연결을 끊었어요.');
}

// 클립보드에 쓸 내용이 비동기로 만들어질 때: 사파리는 await 뒤에 쓰면 거절하므로 ClipboardItem에 promise로 넘긴다
async function copyText(textPromise) {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': Promise.resolve(textPromise).then((t) => new Blob([t], { type: 'text/plain' })) })]);
      return;
    } catch { /* 아래 방법으로 */ }
  }
  await navigator.clipboard.writeText(await textPromise);
}
async function copyRecordText() {
  try {
    await copyText(recordText());
    toastSync('기록을 글로 복사했어요. Claude 대화에 붙여넣으세요.');
  } catch {
    toastSync('복사하지 못했어요.');
  }
}
async function copyDriveScript() {
  const text = fetch('tools/drive-apps-script.gs', { cache: 'no-store' }).then((r) => {
    if (!r.ok) throw new Error(r.status);
    return r.text();
  });
  try {
    await copyText(text);
    toastSync('스크립트를 복사했어요. script.google.com 새 프로젝트에 붙여넣으세요.');
  } catch {
    toastSync('복사하지 못했어요. GitHub 저장소의 tools/drive-apps-script.gs를 열어 복사해 주세요.');
  }
}
// fetch 자체가 실패하면 TypeError (인터넷이 없거나, 주소가 틀려 구글 로그인 화면으로 넘어간 경우).
// 시간 제한에 걸리면 TimeoutError — 보통 **배포를 새로 해서 /exec 주소가 바뀐** 경우다.
function driveFailText(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return '드라이브가 20초 안에 답하지 않았어요. 스크립트를 다시 배포했다면 웹 앱 주소가 바뀌었을 수 있어요 — 다시 연결해 주세요.';
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return '인터넷이 끊겨 있어요. 연결되면 다시 저장할게요.';
  }
  if (err instanceof TypeError) {
    return '드라이브에 연결하지 못했어요. 웹 앱 주소가 맞는지, 배포 설정이 "액세스: 모든 사용자"인지 확인해 주세요.';
  }
  return err?.message || '드라이브에 저장하지 못했어요.';
}

function setDriveBusy(on) {
  const btn = document.querySelector('#drivePushBtn');
  if (btn) { btn.disabled = on; btn.textContent = on ? '저장 중…' : '지금 저장'; }
}

// ---------- ② 파일 자동 저장 ----------
const canUseFile = () => typeof window !== 'undefined' && 'showSaveFilePicker' in window;

// 파일 핸들은 JSON으로 저장할 수 없어서 IndexedDB에 넣는다.
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('fitness-log-sync', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('handles');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      // 여기서 난 예외는 이벤트 핸들러 밖으로 새어나가 promise가 영영 안 끝난다. 꼭 잡아서 reject.
      try {
        const tx = req.result.transaction('handles', mode);
        const out = fn(tx.objectStore('handles'));
        tx.oncomplete = () => resolve(out?.result);
        tx.onerror = () => reject(tx.error);
      } catch (err) {
        reject(err);
      }
    };
  });
}

async function pickSyncFile() {
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      suggestedName: 'fitness-log.json',
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
    });
  } catch {
    return;                       // 사용자가 취소한 경우 — 아무 말 없이 돌아간다
  }
  fileHandle = handle;
  let remembered = true;
  try {
    await idb('readwrite', (st) => st.put(handle, 'file'));
  } catch {
    remembered = false;           // 시크릿 창 등에서 IndexedDB를 못 쓰는 경우
  }
  // 다른 기기에서 쓰던 파일을 고른 경우가 있으니, 덮어쓰기 전에 먼저 읽어서 합친다.
  await readSyncFile({ quiet: true });
  await writeSyncFile();
  if (!syncMsg) {
    toastSync(remembered
      ? '이제 기록이 이 파일에 자동 저장돼요.'
      : '이 창에서는 자동 저장되지만, 브라우저를 닫으면 파일을 다시 지정해야 해요.');
  }
  renderSync();
}

async function writeSyncFile() {
  if (!fileHandle) return;
  try {
    const perm = await fileHandle.queryPermission?.({ mode: 'readwrite' });
    if (perm && perm !== 'granted') throw new Error('권한 없음');   // 브라우저를 다시 열면 권한이 풀린다
    const w = await fileHandle.createWritable();
    await w.write(JSON.stringify(state, null, 2));
    await w.close();
    sync.lastFile = Date.now();
    saveSync();
    if (fileBlocked) { fileBlocked = false; renderSync(); }
  } catch {
    // 조용히 넘어가면 저장된 줄 알고 기록을 잃는다. 카드에 "다시 연결" 상태로 표시한다.
    if (!fileBlocked) { fileBlocked = true; renderSync(); }
  }
}

function scheduleAutoSave() {
  if (!fileHandle) return;
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(writeSyncFile, AUTO_SAVE_DELAY);
}

async function readSyncFile({ quiet = false } = {}) {
  if (!fileHandle) return;
  try {
    if ((await fileHandle.requestPermission?.({ mode: 'readwrite' })) === 'denied') {
      if (!quiet) toastSync('파일 권한이 없어요.');
      return;
    }
    const text = await (await fileHandle.getFile()).text();
    if (!text.trim()) return;
    const changed = mergeState(JSON.parse(text));
    if (changed || !quiet) afterMerge(changed, '파일');
  } catch (err) {
    if (!quiet) toastSync(`파일을 읽지 못했어요. ${err.message}`);
  }
}

// 권한이 풀린 파일에 다시 접근 권한을 받는다 (버튼 클릭이라는 사용자 동작이 있어야 물어볼 수 있다)
async function relinkSyncFile() {
  if (!fileHandle) return;
  try {
    const perm = await fileHandle.requestPermission?.({ mode: 'readwrite' });
    if (perm && perm !== 'granted') { toastSync('파일 권한이 없어요.'); return; }
    fileBlocked = false;
    await readSyncFile({ quiet: true });
    await writeSyncFile();
    if (!syncMsg) toastSync('다시 연결했어요.');
  } catch {
    toastSync('파일에 다시 연결하지 못했어요. 파일을 다시 지정해 주세요.');
  }
  renderSync();
}

async function forgetSyncFile() {
  if (!confirm('파일 자동 저장을 끌까요?\n(이미 저장된 파일은 그대로 남습니다)')) return;
  fileHandle = null;
  fileBlocked = false;
  await idb('readwrite', (st) => st.delete('file')).catch(() => {});
  sync.lastFile = 0;
  saveSync();
  toastSync('자동 저장을 껐어요.');
  renderSync();
}

// ---------- ③ 휴대폰: 파일로 내보내 공유 ----------
function backupFile() {
  return new File([JSON.stringify(state, null, 2)], 'fitness-log.json', { type: 'application/json' });
}
const canShare = () => typeof navigator !== 'undefined'
  && !!navigator.canShare?.({ files: [new File([''], 'x.json', { type: 'application/json' })] });

async function shareBackup() {
  try {
    await navigator.share({ files: [backupFile()], title: '식단·운동 기록' });
    markBackup();                  // 공유 창에서 어딘가에 저장했으면 그게 사본이다
  } catch { /* 사용자가 취소했거나 공유할 앱이 없는 경우 */ }
}

// ---------- 화면 ----------
function fmtAgo(ts) {
  if (!ts) return '아직 없음';
  const min = Math.floor((Date.now() - ts) / 60000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  if (min < 1440) return `${Math.floor(min / 60)}시간 전`;
  return `${Math.floor(min / 1440)}일 전`;
}
function setSyncBusy(on) {
  const btn = document.querySelector('#gistSyncBtn');
  if (btn) { btn.disabled = on; btn.textContent = on ? '동기화 중…' : '지금 동기화'; }
}

// 저장이 끊긴 상태를 한 줄로 (三 메뉴의 빨간 점·"동기화·백업" 밑 글). 카드가 메뉴 속에 있어서 밖에서도 보여야 한다
function syncTrouble() {
  return fileBlocked ? '파일에 저장 안 되는 중' : driveError ? '드라이브 저장 실패' : '';
}

function renderSync() {
  if (typeof renderMenuNotes === 'function') renderMenuNotes();
  const el = document.querySelector('#syncCard');
  if (!el) return;
  el.innerHTML = `
    <h3>다른 기기와 동기화</h3>
    ${syncMsg ? `<p class="sync-msg">${esc(syncMsg)}</p>` : ''}
    <p class="hint">기록은 기기마다 따로 저장돼요. 아래 방법으로 맞출 수 있고, <b>어느 쪽이든 합칠 때 기록이 사라지지 않아요.</b>
      같은 날에 이 PC에서 점심을, 휴대폰에서 저녁을 적었어도 둘 다 남습니다.</p>

    <div class="sync-row">
      <div>
        <strong>PC · 파일 자동 저장 <span class="tag">토큰 없음</span></strong>
        <p class="hint">${canUseFile()
          ? `OneDrive·구글드라이브 폴더에 파일을 한 번 지정해 두면 이후 자동으로 저장돼요.
             다른 PC에서 같은 파일을 지정하면 합쳐집니다.<br>
             ${!fileHandle ? '아직 지정 안 함'
               : fileBlocked ? '<b class="warn-text">지금은 파일에 저장되지 않고 있어요. 브라우저를 다시 열면 권한이 풀립니다 — 아래 버튼으로 다시 연결해 주세요.</b>'
               : `마지막 저장: ${fmtAgo(sync.lastFile)}`}`
          : '이 브라우저는 지원하지 않아요. 아래 휴대폰 방법을 쓰거나 크롬·엣지 PC에서 열어 주세요.'}</p>
      </div>
      <div class="sync-btns">
        ${!canUseFile() ? ''
          : !fileHandle
            ? '<button id="filePickBtn" class="primary">파일 지정</button>'
            : fileBlocked
              ? `<button id="fileRelinkBtn" class="primary">다시 연결</button>
                 <button id="fileOffBtn">끄기</button>`
              : `<button id="fileReadBtn" class="primary">파일에서 불러오기</button>
                 <button id="fileOffBtn">끄기</button>`}
      </div>
    </div>

    <div class="sync-row">
      <div>
        <strong>휴대폰 <span class="tag">토큰 없음</span></strong>
        <p class="hint">휴대폰은 브라우저 제약으로 자동 저장이 안 돼요.
          ${canShare() ? '<b>내보내 공유</b>를 눌러 드라이브 앱에 저장하고' : '아래 <b>내보내기</b>로 파일을 드라이브에 올리고'},
          다른 기기에선 <b>가져오기</b>로 그 파일을 고르면 합쳐집니다.</p>
      </div>
      <div class="sync-btns">
        ${canShare() ? '<button id="shareBtn" class="primary">내보내 공유</button>' : ''}
        <button id="jumpBackup">내보내기 / 가져오기</button>
      </div>
    </div>

    <div class="sync-row" id="driveRow">
      <div>
        <strong>Claude 연결 · 구글 드라이브</strong>
        <p class="hint">${!sync.driveUrl ? '연결 안 됨'
          : driveError ? `<b class="warn-text">${esc(driveError)}</b>`
          : `마지막 저장: ${fmtAgo(sync.lastDrive)}`}</p>
      </div>
      <div class="sync-btns">
        ${sync.driveUrl
          ? `<button id="drivePushBtn" class="primary">지금 저장</button>
             ${sync.driveDoc ? '<button id="driveDocBtn">문서 열기</button>' : ''}
             ${driveError ? '<button id="driveOnBtn">다시 연결</button>' : ''}
             <button id="driveOffBtn">끊기</button>`
          : `<button id="driveOnBtn" class="primary">연결하기</button>
             <button id="driveScriptBtn">스크립트 복사</button>`}
        <button id="copyTextBtn">글로 복사</button>
      </div>
    </div>

    <details class="sync-adv"${advOpen ? ' open' : ''}>
      <summary>자동으로 맞추고 싶다면 — GitHub Gist <span class="tag warn">토큰 필요</span></summary>
      <div class="sync-row">
        <div>
          <p class="hint">휴대폰까지 자동으로 맞출 수 있는 유일한 방법이지만, GitHub 개인 토큰을 이 기기 브라우저에 저장해야 해요.
            (<code>gist</code> 권한만 준 토큰을 쓰고, 공용 PC에서는 쓰지 마세요. 토큰은 백업 파일에 들어가지 않아요.)<br>
            ${sync.token
              ? `마지막 동기화: ${fmtAgo(sync.lastGist)} · 열어둔 동안 5분마다, 기록을 고치면 잠시 뒤 자동으로 맞춰요`
              : '연결 안 됨'}</p>
        </div>
        <div class="sync-btns">
          ${sync.token
            ? `<button id="gistSyncBtn" class="primary">지금 동기화</button>
               <button id="gistOffBtn">연결 해제</button>`
            : '<button id="gistOnBtn">연결하기</button>'}
        </div>
      </div>
    </details>`;

  // 다시 그릴 때마다 접히지 않도록 펼침 상태를 기억한다
  const adv = el.querySelector('.sync-adv');
  if (adv) adv.addEventListener('toggle', () => { advOpen = adv.open; });
}

// ---------- 시작 ----------
async function initSync() {
  loadSync();
  advOpen = advOpen || !!sync.token;   // 이미 쓰고 있으면 펼쳐 둔다 (사용자가 먼저 펼쳤으면 그대로)
  document.addEventListener('click', (e) => {
    const id = e.target.closest('button')?.id;
    if (id === 'gistOnBtn') connectGist();
    else if (id === 'gistSyncBtn') gistSync();
    else if (id === 'gistOffBtn') disconnectGist();
    else if (id === 'filePickBtn') pickSyncFile();
    else if (id === 'fileReadBtn') readSyncFile();
    else if (id === 'fileRelinkBtn') relinkSyncFile();
    else if (id === 'fileOffBtn') forgetSyncFile();
    else if (id === 'shareBtn') shareBackup();
    else if (id === 'driveOnBtn') connectDrive();
    else if (id === 'drivePushBtn') drivePush({ force: true });
    else if (id === 'driveOffBtn') disconnectDrive();
    else if (id === 'driveDocBtn') window.open(sync.driveDoc, '_blank', 'noopener');
    else if (id === 'driveScriptBtn') copyDriveScript();
    else if (id === 'copyTextBtn') copyRecordText();
    else if (id === 'jumpBackup') document.querySelector('.card.backup')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  if (canUseFile()) {
    try {
      fileHandle = await idb('readonly', (st) => st.get('file'));
      // 이미 허락받은 상태면 조용히 최신 내용을 가져온다
      if (fileHandle && (await fileHandle.queryPermission?.({ mode: 'readwrite' })) === 'granted') {
        await readSyncFile({ quiet: true });
      }
    } catch { /* 핸들이 없거나 IndexedDB를 못 쓰는 경우 */ }
  }
  renderSync();
  if (sync.token) {
    gistSync();                   // 열 때 한 번 맞춰 둔다
    startAutoSync();
  }
  if (sync.driveUrl) drivePush({ quiet: true });   // 못 보낸 게 있거나 날이 바뀌었으면 (같으면 아무것도 안 함)
}
