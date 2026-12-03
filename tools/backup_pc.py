"""PC에만 있는 것(학습 데이터 tools/aihub/ + 앱에서 내보낸 기록)을 zip 하나로 모은다.

이 PC를 못 쓰게 되기 전에 한 번 돌려서 나온 zip을 USB·외장 하드에 옮겨 둔다.
앱 자체와 코드는 GitHub에 있으므로 여기 안 넣는다.

    py -3.12 tools/backup_pc.py              # 홈 폴더(C:\\Users\\이름)에 fitness-log-backup-날짜.zip
    py -3.12 tools/backup_pc.py --dry-run    # 무엇이 들어가는지 크기만 본다 (zip은 안 만든다)
    py -3.12 tools/backup_pc.py --min        # 다시 못 구하는 것·몇 시간짜리 계산만 (0.5GB쯤)
    py -3.12 tools/backup_pc.py --out E:\\    # USB에 바로

넣지 않는 것: 받다 남은 tar·zip(수십 GB, 다시 받으면 된다), 합성 식판 벤치마크(trays-synth — make_trays.py bench로 다시 만든다).
AI Hub 데이터는 재배포·국외 반출 금지다. 이 zip은 내 USB·외장 하드에만 두고 GitHub·공유 폴더에 올리지 말 것.
그래서 OneDrive·구글 드라이브·Dropbox처럼 저절로 올라가는 폴더에는 만들지 않는다(윈도우 바탕화면은 OneDrive에 묶여 있는 일이 많다).
표준 라이브러리만 쓴다.
"""
import argparse
import datetime
import os
import re
import shutil
import subprocess
import sys
import zipfile

# 윈도우 콘솔은 기본이 cp949라 기호에서 print가 터진다(score_trays.py에서 실제로 났다)
try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
AIHUB = os.path.join(HERE, 'aihub')

# 받다 남은 큰 파일 — 다시 받으면 되니 안 넣는다 (kfood.zip 16GB, 74번 tar 최대 31GB)
SKIP_NAMES = {'kfood.zip', 'kfood.tar', 'cur.tar'}
SKIP_EXT = ('.tar', '.tmp', '.part')
SKIP_DIRS = {'__pycache__', 'trays-synth'}
# --min: 다시 못 구하는 것(진짜 식판 사진)과 계산에 몇 시간씩 걸린 벡터, 코드표만
MIN_KEEP = ('trays/', 'kfood-emb.npz', 'f74-emb.npz', 'f74b-emb.npz', 'tray-aug-emb.npz', 'f74/foods74.json')
# 이미 압축된 형식은 다시 압축해도 안 줄고 시간만 든다
STORED_EXT = ('.jpg', '.jpeg', '.png', '.webp', '.zip', '.xlsx', '.onnx', '.gz')
# 앱의 "내보내기" 파일 이름 (app.js: fitness-log-YYYY-MM-DD.json, fitness-log-사진포함-YYYY-MM-DD.json)
RECORD_RE = re.compile(r'^fitness-log-(사진포함-)?(\d{4}-\d{2}-\d{2})( \(\d+\))?\.json$')


def gb(n):
    return f'{n / 1024 ** 3:.2f}GB' if n >= 1024 ** 3 else f'{n / 1024 ** 2:.1f}MB'


def skipped(rel):
    parts = rel.split('/')
    if any(p in SKIP_DIRS for p in parts[:-1]):
        return True
    name = parts[-1]
    return name in SKIP_NAMES or name.lower().endswith(SKIP_EXT) or '.part' in name.lower()


def aihub_files(src, minimal):
    """(zip 안 경로, 실제 경로, 크기) 목록과 뺀 것들."""
    keep, left_out = [], []
    if not os.path.isdir(src):
        return keep, left_out
    for d, dirs, files in os.walk(src):
        dirs.sort()
        for fn in sorted(files):
            path = os.path.join(d, fn)
            rel = os.path.relpath(path, src).replace(os.sep, '/')
            size = os.path.getsize(path)
            if skipped(rel) or (minimal and not any(rel == k or rel.startswith(k) for k in MIN_KEEP)):
                left_out.append((rel, size))
            else:
                keep.append(('aihub/' + rel, path, size))
    return keep, left_out


# 저절로 클라우드에 올라가는 폴더 — 여기 만들면 AI Hub 데이터가 밖으로 나간다
CLOUD_MARKS = ('onedrive', 'google drive', 'googledrive', '내 드라이브', 'my drive', 'dropbox', 'icloud')


def in_cloud_folder(path):
    p = os.path.abspath(path).lower()
    for k in ('OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'):
        e = os.environ.get(k)
        if e and (p + os.sep).startswith(os.path.abspath(e).lower() + os.sep):
            return True
    return any(m in part for part in re.split(r'[\\/]+', p) for m in CLOUD_MARKS)


def record_dirs():
    home = os.path.expanduser('~')
    names = ['Downloads', 'Desktop', '다운로드', '바탕 화면', os.path.join('OneDrive', 'Desktop'), os.path.join('OneDrive', '바탕 화면')]
    return [p for p in (os.path.join(home, n) for n in names) if os.path.isdir(p)]


def find_records(dirs):
    """앱에서 내보낸 파일 중 가장 최근 것: 기록만 하나, 사진 포함 하나."""
    best = {}
    for d in dirs:
        for fn in os.listdir(d):
            m = RECORD_RE.match(fn)
            if not m:
                continue
            kind = 'photos' if m.group(1) else 'plain'
            path = os.path.join(d, fn)
            key = (m.group(2), os.path.getmtime(path))
            if kind not in best or key > best[kind][0]:
                best[kind] = (key, path)
    return {k: v[1] for k, v in best.items()}


def git_warnings():
    out = []
    try:
        run = lambda *a: subprocess.run(['git', '-C', ROOT, *a], capture_output=True, text=True, encoding='utf-8', timeout=30)
        st = run('status', '--porcelain')
        if st.returncode != 0:
            return ['git 상태를 못 읽었어요 — 직접 `git status`로 확인해 주세요']
        if st.stdout.strip():
            out.append(f'커밋 안 한 변경 {len(st.stdout.strip().splitlines())}개 — 커밋·push 하세요 (`git status`)')
        ahead = run('rev-list', '--count', 'origin/main..HEAD')
        if ahead.returncode == 0 and ahead.stdout.strip() not in ('', '0'):
            out.append(f'push 안 한 커밋 {ahead.stdout.strip()}개 — `git push` 하세요')
    except Exception:
        out.append('git을 못 찾았어요 — 직접 `git status`로 확인해 주세요')
    return out


README = """fitness-log 백업 ({date})

이 PC에만 있던 것을 모은 파일이에요. 앱과 코드는 GitHub(mkwakm/fitness-log)에 있어서 여기 없어요.

[records/]  앱에서 내보낸 기록
  휴대폰이나 다른 기기의 앱에서 三 메뉴 → 동기화·백업 → 가져오기로 넣으면 지금 기록과 합쳐져요(덮어쓰지 않아요).
  "사진포함" 파일은 식단·눈바디 사진까지 들어 있어요.

[aihub/]  음식 사진 인식 학습 데이터 (앱에는 필요 없음 — 다시 학습할 때만)
  저장소를 받은 뒤 이 폴더 안의 내용을 <저장소>/tools/aihub/ 에 그대로 풀면 이어서 쓸 수 있어요.
  trays/            진짜 급식 식판 사진 + 정답 이름(names.json) — 다시 못 구해요
  kfood-emb.npz     79번(140종) 사진의 벡터 — 원본 사진은 이미 지워서 이게 남은 전부예요
  f74-emb.npz, f74b-emb.npz   74번 사진의 벡터(가운데 자르기 / 음식 상자로 자르기)
  f74/img/          74번에서 골라 줄인 사진 (다시 받으려면 177GB)
  f74/labels_val.zip, foods74.json, nutri.xlsx   음식 상자·코드표
  tray-emb/         합성 식판 특징 (식판 찾기 다시 학습할 때만)
  dinov2-small-q8.onnx  인식 모델 (Apache 2.0, 없으면 스크립트가 다시 받아요)

AI Hub 데이터(「한국 이미지(음식)」「음식 이미지 및 영양정보 텍스트」, 한국지능정보사회진흥원)는
재배포·국외 반출 금지예요. 이 파일은 내 USB·외장 하드에만 두고 GitHub·공유 폴더·메신저에 올리지 마세요.

들어간 파일: {count}개, {size}
"""


def main():
    ap = argparse.ArgumentParser(description='PC에만 있는 학습 데이터·기록을 zip 하나로')
    ap.add_argument('--out', default=None, help='zip을 둘 폴더 (기본: 홈 폴더). USB면 E:\\처럼')
    ap.add_argument('--min', action='store_true', help='다시 못 구하는 것과 벡터만 (0.5GB쯤)')
    ap.add_argument('--dry-run', action='store_true', help='무엇이 들어가는지만 보여 주고 zip은 안 만든다')
    ap.add_argument('--src', default=AIHUB, help=argparse.SUPPRESS)              # 테스트용
    ap.add_argument('--records-dir', action='append', help=argparse.SUPPRESS)    # 테스트용
    a = ap.parse_args()

    for w in git_warnings():
        print('! ' + w)

    files, left_out = aihub_files(a.src, a.min)
    if not os.path.isdir(a.src):
        print(f'! 학습 데이터 폴더가 없어요: {a.src}')

    recs = find_records(a.records_dir or record_dirs())
    today = datetime.date.today()
    if not recs:
        print('! 앱에서 내보낸 기록 파일을 못 찾았어요 (다운로드·바탕화면).')
        print('  이 PC에서 앱을 썼다면: 앱 三 메뉴 → 동기화·백업 → "사진까지 내보내기" 후 다시 돌리세요.')
    for kind, path in sorted(recs.items()):
        files.append(('records/' + os.path.basename(path), path, os.path.getsize(path)))
        age = (today - datetime.date.fromisoformat(RECORD_RE.match(os.path.basename(path)).group(2))).days
        if age > 3:
            print(f'! 기록 파일이 {age}일 전 것이에요: {os.path.basename(path)} — 새로 내보내면 그 뒤 기록도 들어가요')

    total = sum(s for _, _, s in files)
    groups = {}
    for arc, _, s in files:
        parts = arc.split('/')
        g = '/'.join(parts[:3]) if parts[1] == 'f74' and len(parts) > 3 else '/'.join(parts[:2])
        groups[g] = groups.get(g, 0) + s
    print('\n넣을 것')
    for g, s in sorted(groups.items(), key=lambda x: -x[1]):
        print(f'  {gb(s):>9}  {g}')
    print(f'  {gb(total):>9}  합계 ({len(files)}개)')
    if left_out:
        lo = sum(s for _, s in left_out)
        print(f'\n뺀 것 {gb(lo)} ({len(left_out)}개)' + (' — --min이라 벡터·식판 사진만 넣었어요' if a.min else ''))
        for rel, s in sorted(left_out, key=lambda x: -x[1])[:6]:
            print(f'  {gb(s):>9}  {rel}')
    if not files:
        print('\n넣을 게 없어요.')
        return 1
    if a.dry_run:
        print('\n(--dry-run이라 zip은 안 만들었어요)')
        return 0

    out_dir = a.out or os.path.expanduser('~')
    if in_cloud_folder(out_dir):
        print(f'! {out_dir}는 클라우드(OneDrive·구글 드라이브 등)에 저절로 올라가는 폴더예요 — AI Hub 데이터는 국외 반출·재배포 금지라 여기엔 안 만들어요.')
        print('  USB(--out E:\\)나 이 PC의 일반 폴더(--out C:\\backup)를 고르세요.')
        return 1
    os.makedirs(out_dir, exist_ok=True)
    try:
        inside = os.path.commonpath([os.path.abspath(out_dir), ROOT]) == ROOT
    except ValueError:              # 윈도우에서 드라이브가 다르면(USB) commonpath가 터진다 — 그럼 밖이다
        inside = False
    if inside:
        print(f'! 저장소 안({out_dir})에는 만들지 않아요 — 실수로 커밋되면 AI Hub 데이터가 올라가요. --out으로 밖을 고르세요.')
        return 1
    free = shutil.disk_usage(out_dir).free
    if free < total * 1.05 + 50 * 1024 ** 2:
        print(f'! {out_dir}에 자리가 모자라요 (필요 {gb(total)}, 남은 {gb(free)})')
        return 1

    name = f'fitness-log-backup-{today:%Y%m%d}{"-min" if a.min else ""}.zip'
    dest = os.path.join(out_dir, name)
    tmp = dest + '.making'          # 끊겨도 멀쩡한 zip처럼 보이는 파일이 남지 않게
    print(f'\n만드는 중 → {dest}')
    done = 0
    step = max(total // 20, 1)
    mark = step
    with zipfile.ZipFile(tmp, 'w', allowZip64=True) as z:
        z.writestr('README.txt', '\ufeff' + README.format(date=today.isoformat(), count=len(files), size=gb(total)),
                   compress_type=zipfile.ZIP_DEFLATED)
        for arc, path, size in files:
            kind = zipfile.ZIP_STORED if path.lower().endswith(STORED_EXT) else zipfile.ZIP_DEFLATED
            z.write(path, arc, compress_type=kind)
            done += size
            if done >= mark:
                print(f'  {done * 100 // total:3d}%  {gb(done)} / {gb(total)}', flush=True)
                mark += step
    print('확인하는 중 (다 읽어서 깨진 데가 없는지)…', flush=True)
    with zipfile.ZipFile(tmp) as z:
        bad = z.testzip()
        n = len(z.namelist())
    if bad or n != len(files) + 1:
        print(f'! zip이 이상해요 ({bad or f"{n}개"}) — 지우고 다시 돌려 주세요: {tmp}')
        return 1
    os.replace(tmp, dest)
    print(f'\n다 됐어요: {dest} ({gb(os.path.getsize(dest))})')
    print('USB·외장 하드에 옮겨 두세요. GitHub·공유 폴더에는 올리지 마세요(AI Hub 재배포 금지).')
    return 0


if __name__ == '__main__':
    sys.exit(main())
