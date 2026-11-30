"""AI Hub 한식 사진 → food-vision.json (사진으로 넣기의 기본 분류기, vision.js의 VISION_HEAD_URL)

**한국에 있는 PC에서 돌릴 것.** AI Hub는 해외에서 받는 걸 막고("해외에서의 데이터 다운로드를 제한"),
이용정책도 데이터를 국외로 옮기지 말라고 한다. 그래서 사진은 이 PC 밖으로 안 나가고(저장소에도 안 올린다),
학습 결과인 food-vision.json(숫자 표, 약 0.6MB)만 저장소에 올린다.

    pip install onnxruntime numpy pillow
    # 키: AI Hub 'AI 허브 오픈 API' 페이지의 API key 발급 (이메일로 온다). 메뉴(AI 개발지원)에 안 보여서
    #     https://www.aihub.or.kr/devsport/apishell/list.do?currMenu=403 로 바로 들어간다. 데이터셋 다운로드 승인도 필요
    set AIHUB_APIKEY=키          (Windows cmd)    /  export AIHUB_APIKEY=키   (macOS·리눅스·Git Bash)
    python tools/train_food_vision.py download     # 한국 이미지(음식) 16GB → tools/aihub/kfood.zip (잠깐 32GB 필요)
    python tools/train_food_vision.py train        # → food-vision.json (음식마다 300장, 1시간 안쪽)

이미 aihubshell 등으로 받은 zip이 있으면 `train --zip 경로`. 받다가 끊기면 다시 `download` — 이어서 받는다.

방식 (vision.js와 같아야 한다):
- 앱과 같은 모델 DINOv2-small(q8)로 사진을 768개 숫자로 바꾼다: [CLS] + 나머지 조각 평균. 줄이기는
  짧은 변 256(bicubic) → 가운데 224. 브라우저와 사진 줄이는 방식이 조금 달라 숫자가 0.97~0.99만큼 닮는데,
  시험해 보니 여기서 학습해 브라우저에서 써도 정확도가 같았다(87.4% ↔ 87.4%).
- 평균을 빼고 길이 1로 맞춘 뒤 softmax 회귀. 앱은 scale × (W_c · q) + b_c 로 확률을 낸다.
- 라벨은 사진이 든 폴더 이름. food-db.js의 음식 이름과 달라야 칼로리가 나오므로 다르면 LABEL_MAP에 적는다.
  tests/vision.test.mjs가 food-vision.json의 라벨이 모두 표에서 찾아지는지 검사한다.
"""
import argparse, base64, io, json, os, random, sys, tarfile, time, urllib.request, zipfile
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORK = os.path.join(HERE, 'aihub')               # 받은 데이터·캐시. .gitignore에 있다 — 절대 커밋하지 말 것
MODEL_ID = 'onnx-community/dinov2-small'         # vision.js의 VISION_MODEL과 같아야 한다
MODEL_URL = f'https://huggingface.co/{MODEL_ID}/resolve/main/onnx/model_quantized.onnx'
DATASET, FILE = 79, 50036                        # 한국 이미지(음식) / kfood.zip
DOWN_URL = f'https://api.aihub.or.kr/down/0.6/{DATASET}.do?fileSn={FILE}'
OUT = os.path.join(ROOT, 'food-vision.json')
IMG_EXT = ('.jpg', '.jpeg', '.png', '.bmp', '.webp')
# AI Hub 폴더 이름 → food-db.js 이름 (표기가 다를 때만). 학습 뒤 출력되는 "표에 없는 이름"을 보고 채운다.
# None이면 뺀다: food-db.js에 없는 음식이라 알아봐도 칼로리를 못 낸다. 표에 더하면 여기서 지우고 다시 train.
LABEL_MAP = {
    '꽈리고추무침': '꽈리고추조림',   # 표에 무침이 없다 (79번 쪽 이름)
    # 같은 음식을 표에서는 다른 이름으로 적었다 (그대로 두면 "볶음 평균"처럼 끝말 평균으로만 잡히거나 못 찾는다)
    '계란후라이': '달걀부침', '동그랑땡': '완자전', '콩자반': '콩조림', '도토리묵': '도토리묵무침',
    '감자채볶음': '감자볶음', '고추장진미채볶음': '오징어채볶음', '도라지무침': '도라지생채',
    '북엇국': '북어국', '소세지볶음': '소시지볶음', '시래기국': '시래기 된장국',
    # 두 음식을 한 폴더에 묶어 두었다 (밑줄 이름이 화면에 그대로 뜬다)
    '곰탕_설렁탕': '설렁탕', '떡국_만두국': '떡국',
    # 표에 이름이 다르게 있다 (예전엔 None으로 뺐던 것 — 2026-11-28에 food-db.js ①에 9종을 더했다)
    '닭계장': '닭고기육개장',
}

# 74번(400종) 음식 이름 → food-db.js 이름. 없으면 이름 그대로 쓴다. None이면 뺀다.
# 400종 중 381종은 표에 그대로 있고, 아래 18종만 표에서 다른 이름으로 적혀 있다
# (쥐치채는 표에 아예 없어서 food-db.js ①에 더했다).
FOOD74_MAP = {
    '도토리묵': '도토리묵무침', '무말랭이': '무말랭이무침', '고들빼기': '고들빼기김치',
    '무피클': '단무지', '오이피클': '오이지', '오징어젓갈': '오징어젓', '육사시미': '육회',
    '메밀전병': '메밀전', '찰떡': '인절미', '깨강정': '유과', '닭개장': '닭고기육개장',
    '참꼬막': '꼬막찜', '닭꼬치': '닭꼬치구이', '돼지갈비': '돼지갈비구이',
    '양념왕갈비': '소갈비구이', '치킨윙': '후라이드치킨', '동그랑땡': '완자전',
    '호박부침개': '애호박부침개',
    # 표에 같은 음식이 다른 이름으로 있는 것들. 그냥 두면 "무침"·"전"·"구이" 같은 끝말 평균으로만
    # 잡혀서 칼로리가 엉뚱해진다 (tests/vision.test.mjs가 이런 이름을 잡아낸다).
    '골뱅이국수무침': '골뱅이무침', '꽈리고추무침': '꽈리고추조림', '달래나물무침': '달래무침',
    '가자미전': '생선전', '야채전': '채소전', '육전': '완자전', '두부구이': '두부부침',
    '생선가스': '생선까스', '선지(해장)국': '선지해장국', '소세지볶음': '소시지볶음',
    '콩나물': '콩나물무침', '탕국': '소고기무국',
    '돼지껍데기볶음': '돼지껍데기구이', '모래집튀김': '닭모래집튀김',
}


def log(*a):
    print(*a, flush=True)


# ---------- 받기 ----------
def fetch(url, dest, headers=None):
    """끊기면 이어 받는다(Range). 진행률을 찍는다."""
    have = os.path.getsize(dest) if os.path.exists(dest) else 0
    req = urllib.request.Request(url, headers={**(headers or {}), **({'Range': f'bytes={have}-'} if have else {})})
    try:
        res = urllib.request.urlopen(req, timeout=60)
    except urllib.error.HTTPError as e:
        if e.code == 416:          # 이미 다 받음
            return
        body = e.read().decode('utf-8', 'replace')[:300]
        sys.exit(f'받기 실패 ({e.code}): {body}')
    if have and res.status != 206:
        have = 0                   # 이어 받기를 안 받아 주면 처음부터
    total = int(res.headers.get('Content-Length') or 0) + have
    ctype = res.headers.get('Content-Type', '')
    if ctype.startswith('text/'):
        sys.exit('받기 실패: ' + res.read(500).decode('utf-8', 'replace'))
    t0, done = time.time(), have
    with open(dest, 'ab' if have else 'wb') as f:
        while chunk := res.read(1 << 20):
            f.write(chunk)
            done += len(chunk)
            if time.time() - t0 > 5:
                t0 = time.time()
                log(f'  {done / 1e9:.1f} / {total / 1e9:.1f} GB' if total else f'  {done / 1e9:.1f} GB')


def download():
    key = os.environ.get('AIHUB_APIKEY')
    if not key:
        sys.exit('AIHUB_APIKEY 환경 변수에 AI Hub API 키를 넣어 주세요 (파일 맨 위 설명 참고).')
    os.makedirs(WORK, exist_ok=True)
    tar_path, zip_path = os.path.join(WORK, 'kfood.tar'), os.path.join(WORK, 'kfood.zip')
    if os.path.exists(zip_path):
        return log('이미 받았어요:', zip_path)
    log('한국 이미지(음식) 받는 중 (16GB, 끊기면 다시 실행하면 이어 받아요)')
    fetch(DOWN_URL, tar_path, {'apikey': key})
    assemble(tar_path, zip_path)
    os.remove(tar_path)
    log('완료:', zip_path)


def assemble(tar_path, zip_path):
    """AI Hub는 tar 안에 zip을 조각(.part0, .part1 …)으로 나눠 담는다. 번호 순서대로 이어 붙인다."""
    with tarfile.open(tar_path) as tar:
        members = [m for m in tar.getmembers() if m.isfile()]
        parts = [m for m in members if '.part' in os.path.basename(m.name)]
        if parts:
            parts.sort(key=lambda m: int(m.name.rsplit('.part', 1)[1] or 0))
        else:
            parts = [m for m in members if m.name.lower().endswith('.zip')]
        if not parts:
            sys.exit('tar 안에 zip이 없어요: ' + ', '.join(m.name for m in members[:5]))
        log(f'조각 {len(parts)}개 이어 붙이는 중')
        with open(zip_path, 'wb') as out:
            for m in parts:
                src = tar.extractfile(m)
                while chunk := src.read(1 << 20):
                    out.write(chunk)


# ---------- 사진 → 숫자 ----------
MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)


def load_model():
    import onnxruntime as ort
    path = os.path.join(WORK, 'dinov2-small-q8.onnx')
    if not os.path.exists(path):
        log('모델 받는 중 (24MB)')
        os.makedirs(WORK, exist_ok=True)
        fetch(MODEL_URL, path)
    return ort.InferenceSession(path, providers=['CPUExecutionProvider'])


def crop_box(im, cx, cy, bw, bh, margin=0.1):
    """YOLO 비율 좌표(가운데·크기)로 자른다. margin만큼 넓게 잡고 사진 밖은 잘라 낸다."""
    w, h = im.size
    bwp, bhp = max(1, round(bw * (1 + margin) * w)), max(1, round(bh * (1 + margin) * h))
    l, t = round(cx * w - bwp / 2), round(cy * h - bhp / 2)
    r, b = min(w, l + bwp), min(h, t + bhp)      # 자르고 나서 사진 안으로 (먼저 밀면 상자가 커진다)
    l, t = max(0, l), max(0, t)
    if r - l < 2 or b - t < 2:            # 상자가 사진 밖이거나 점만 하면 사진 그대로
        return im
    return im.crop((l, t, r, b))


def read_boxes(zip_path):
    """labels_val.zip → {'<코드>/<파일이름>': (cx, cy, bw, bh)}. 음식은 class 1(0은 접시), 여럿이면 가장 큰 것."""
    out = {}
    with zipfile.ZipFile(zip_path) as z:
        for n in z.namelist():
            if not n.lower().endswith('.txt') or n.count('/') < 1:
                continue
            parts = n.rstrip('/').split('/')
            best = None
            for line in z.read(n).decode('utf-8', 'replace').splitlines():
                f = line.split()
                if len(f) < 5 or f[0] != '1':
                    continue
                try:
                    cx, cy, bw, bh = (float(v) for v in f[1:5])
                except ValueError:
                    continue
                if bw <= 0 or bh <= 0 or not (0 <= cx <= 1 and 0 <= cy <= 1):
                    continue
                if best is None or bw * bh > best[2] * best[3]:
                    best = (cx, cy, bw, bh)
            if best:
                out[parts[-2] + '/' + os.path.splitext(parts[-1])[0]] = best
    log(f'상자를 적어 둔 사진 {len(out)}장')
    return out


def prep(data, box=None):
    import numpy as np
    from PIL import Image
    im = Image.open(io.BytesIO(data)).convert('RGB')
    if box:                               # 음식 상자만 잘라 쓴다 (스캔할 때와 같은 모양으로 배운다)
        im = crop_box(im, *box)
    w, h = im.size
    s = 256 / min(w, h)
    im = im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.BICUBIC)
    w, h = im.size
    l, t = (w - 224) // 2, (h - 224) // 2
    a = (np.asarray(im.crop((l, t, l + 224, t + 224)), np.float32) / 255 - np.array(MEAN, np.float32)) / np.array(STD, np.float32)
    return a.transpose(2, 0, 1)


def embed_all(sess, items, cache_path, box_of=None):
    """items: [(label, 읽기 함수)] → (N, 768). 중간에 끊겨도 다시 돌리면 이어서 (cache)."""
    import numpy as np
    done = {}
    if os.path.exists(cache_path):
        z = np.load(cache_path, allow_pickle=False)
        done = dict(zip(z['keys'].tolist(), z['vecs']))
    todo = [(k, read) for k, read in items if k not in done]
    log(f'사진 {len(items)}장 중 {len(todo)}장을 숫자로 바꾸는 중')
    t0, last = time.time(), time.time()
    for i in range(0, len(todo), 16):
        batch, keys = [], []
        for k, read in todo[i:i + 16]:
            try:
                batch.append(prep(read(), box_of.get(k) if box_of else None))
                keys.append(k)
            except Exception as e:          # 깨진 사진은 건너뛴다
                log('  건너뜀:', k, e)
        if batch:
            hs = sess.run(None, {'pixel_values': np.stack(batch)})[0]
            for k, h in zip(keys, hs):
                done[k] = np.concatenate([h[0], h[1:].mean(0)]).astype(np.float32)
        if time.time() - last > 30 or i + 16 >= len(todo):
            last = time.time()
            np.savez(cache_path, keys=np.array(list(done.keys())), vecs=np.stack(list(done.values())))
            n = min(i + 16, len(todo))
            log(f'  {n}/{len(todo)} · 남은 시간 약 {(time.time() - t0) / n * (len(todo) - n) / 60:.0f}분')
    return done


# ---------- 학습 ----------
def softmax_train(X, y, C, scale=20.0, iters=800, lr=0.5, wd=1e-3):
    import numpy as np
    W = np.zeros((X.shape[1], C), np.float32)
    b = np.zeros(C, np.float32)
    Y = np.eye(C, dtype=np.float32)[y]
    for _ in range(iters):
        L = scale * X @ W + b
        L -= L.max(1, keepdims=True)
        P = np.exp(L)
        P /= P.sum(1, keepdims=True)
        G = (P - Y) / len(y)
        W -= lr * (scale * X.T @ G + wd * W)
        b -= lr * G.sum(0)
    return W, b


def probs(X, W, b, scale):
    import numpy as np
    L = scale * X @ W + b
    L -= L.max(1, keepdims=True)
    P = np.exp(L)
    return P / P.sum(1, keepdims=True)


def unit(X, mean):
    import numpy as np
    Z = X - mean
    return Z / np.linalg.norm(Z, axis=1, keepdims=True)


def add_f74(by_label, src, extra, box_table=None, box_of=None):
    """tools/fetch_food74.py가 담아 둔 400종 사진을 같은 바구니에 넣는다 (폴더 이름이 음식 코드)."""
    table_path = os.path.join(os.path.dirname(extra.rstrip('/\\')), 'foods74.json')
    with open(table_path, encoding='utf-8') as f:
        table = json.load(f)
    prefix = 'f74b/' if box_table is not None else 'f74/'
    added = set()
    for code in sorted(os.listdir(extra)):
        info = table.get(code)
        if not info:
            continue
        label = FOOD74_MAP.get(info['name'], info['name'])
        if not label:
            continue
        folder = os.path.join(extra, code)
        for fn in sorted(os.listdir(folder)):
            key = prefix + code + '/' + fn                 # 캐시 키 (zip 이름과 안 겹치게)
            if box_table is not None:
                bx = box_table.get(code + '/' + os.path.splitext(fn)[0])
                if bx:
                    box_of[key] = bx                        # 상자가 없는 사진은 지금처럼 가운데로 자른다
            by_label[label].append(key)
            src[key] = os.path.join(folder, fn)             # 글자면 파일에서 읽는다
        added.add(label)
    log(f'74번 데이터에서 음식 {len(added)}가지를 더 넣었어요')


def cached_keys(cache_path):
    """숫자로 바꿔 둔 사진 이름들. zip을 지웠어도 이것만 있으면 다시 학습할 수 있다."""
    import numpy as np
    if not os.path.exists(cache_path):
        return []
    with np.load(cache_path, allow_pickle=False) as z:
        return [str(k) for k in z['keys']]


def train(zip_path, per_class, out=OUT, seed=0, extra=None, boxes=None):
    import numpy as np
    by_label, src = defaultdict(list), {}
    if os.path.exists(zip_path):
        zf = zipfile.ZipFile(zip_path)
        # kfood.zip은 분류별 zip(구이.zip, 국.zip …)을 압축 없이 한 번 더 담고 있다. 16GB를 또 풀지 않고 그 자리에서 연다
        zips = [zf] + [zipfile.ZipFile(zf.open(n)) for n in zf.namelist() if n.lower().endswith('.zip')]
        for z in zips:
            for name in z.namelist():
                if name.lower().endswith(IMG_EXT) and '/' in name:
                    label = name.rstrip('/').split('/')[-2].strip()
                    label = LABEL_MAP.get(label, label)
                    if label:
                        by_label[label].append(name)
                        src[name] = z
    else:
        # zip이 없으면 캐시(kfood-emb.npz)에 남은 이름으로 되살린다. 사진 폴더 이름이 곧 음식 이름이라
        # 16GB를 다시 받지 않아도 된다. 새 사진을 더 쓰려면 그때 다시 받으면 된다.
        keys = [k for k in cached_keys(os.path.join(WORK, 'kfood-emb.npz')) if not k.startswith('f74/')]
        if not keys and not extra:
            sys.exit(f'{zip_path}도 캐시도 없어요. 먼저 download를 하거나 --zip으로 받은 파일을 알려 주세요.')
        for name in keys:
            label = LABEL_MAP.get(name.rstrip('/').split('/')[-2].strip(), name.rstrip('/').split('/')[-2].strip())
            if label:
                by_label[label].append(name)
                src[name] = None                     # 캐시에만 있다 (다시 읽을 일이 없다)
        log(f'kfood.zip이 없어 캐시에 저장된 사진 {len(keys)}장으로 학습해요')
    box_of = {}
    if extra:
        add_f74(by_label, src, extra, read_boxes(boxes) if boxes else None, box_of)
    least = min(20, per_class)
    labels = sorted(l for l, v in by_label.items() if len(v) >= least)
    log(f'음식 {len(labels)}가지 (사진 {least}장 미만은 뺌)')
    if not labels:
        sys.exit(f'사진이 든 음식 폴더를 못 찾았어요 (사진 {least}장 이상인 음식이 없음).')
    rnd = random.Random(seed)
    items, val = [], set()
    for l in labels:
        names = sorted(by_label[l])
        rnd.shuffle(names)
        names = names[:per_class]
        val.update(names[:max(5, len(names) // 10)])          # 10%는 시험용으로 남긴다
        items += [((l, n), n) for n in names]
    sess = load_model()
    # 두 데이터는 캐시를 따로 둔다 (한쪽만 다시 받아도 나머지는 그대로 쓴다)
    def loader(n):
        s = src[n]
        if s is None:        # 캐시에만 있는 사진 — embed_all이 부를 일이 없다 (부르면 그게 버그)
            return lambda: (_ for _ in ()).throw(RuntimeError(f'{n}: 원본이 없어요 (kfood.zip을 다시 받아야 합니다)'))
        return (lambda: open(s, 'rb').read()) if isinstance(s, str) else (lambda: s.read(n))
    vecs = {}
    f74cache = 'f74b-emb.npz' if boxes else 'f74-emb.npz'   # 상자로 자른 벡터는 가운데로 자른 것과 섞으면 안 된다
    for cache, names in (('kfood-emb.npz', [n for _, n in items if not isinstance(src[n], str)]),
                         (f74cache, [n for _, n in items if isinstance(src[n], str)])):
        if names:
            log(f'── {cache}: 사진 {len(names)}장 ──')
            vecs.update(embed_all(sess, [(n, loader(n)) for n in names], os.path.join(WORK, cache), box_of))
    rows = [(l, n) for (l, n), _ in items if n in vecs]
    X = np.stack([vecs[n] for _, n in rows])
    y = np.array([labels.index(l) for l, _ in rows])
    is_val = np.array([n in val for _, n in rows])
    mean = X[~is_val].mean(0)
    scale = 20.0
    W, b = softmax_train(unit(X[~is_val], mean), y[~is_val], len(labels), scale)

    P = probs(unit(X[is_val], mean), W, b, scale)
    yt = y[is_val]
    top = P.argsort(1)[:, ::-1]
    ok = top[:, 0] == yt
    log(f'\n시험 사진 {len(yt)}장: 첫 추측 {ok.mean():.1%}, 후보 3개 안에 {np.mean([yt[i] in top[i, :3] for i in range(len(yt))]):.1%}')
    conf = P.max(1)
    for th in (0.4, 0.5, 0.6, 0.7, 0.8):
        m = conf >= th
        log(f'  확신도 {th} 이상만 자동: {m.mean():.0%}가 자동, 그중 {ok[m].mean() if m.any() else 0:.1%} 정답')

    # 다 쓰고 나서 전체(시험용 포함)로 다시 학습해 내보낸다
    mean = X.mean(0)
    W, b = softmax_train(unit(X, mean), y, len(labels), scale)
    head = {
        'model': MODEL_ID,
        'source': 'AI Hub 한국 이미지(음식)' + (' + 음식 이미지 및 영양정보 텍스트' if extra else ''),
        'crop': 'box' if boxes else 'center',
        'trained': time.strftime('%Y-%m-%d'),
        'images': int(len(y)),
        'valAccuracy': round(float(ok.mean()), 4),
        'labels': labels,
        'dim': int(X.shape[1]),
        'mean': [round(float(v), 5) for v in mean],
        # 음식마다 한 줄(labels × dim), Float32를 base64로
        'W': base64.b64encode(np.ascontiguousarray(W.T, dtype='<f4').tobytes()).decode(),
        'b': [round(float(v), 5) for v in b],
        'scale': scale,
    }
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(head, f, ensure_ascii=False, separators=(',', ':'))
    log(f'\n→ {out} ({os.path.getsize(out) / 1e6:.1f}MB)')
    db = open(os.path.join(ROOT, 'food-db.js'), encoding='utf-8').read()
    missing = [l for l in labels if f"'{l}'" not in db and f'"{l}"' not in db and f'{l}:' not in db]
    if missing:
        log('표에서 이름 그대로는 못 찾은 음식 (끝말로 잡힐 수도 있음, 다르면 LABEL_MAP에 적고 다시 train):')
        log('  ' + ', '.join(missing))
    log('다음: vision.js의 VISION_HEAD_URL을 \'food-vision.json\'으로, sw.js FILES에 food-vision.json 추가 → node tests/run.mjs')


# ---------- 자체 검사 ----------
def selftest():
    """상자 자르기가 비율 → 픽셀, 여유, 사진 밖 처리를 맞게 하는지."""
    from PIL import Image
    im = Image.new('RGB', (200, 100))
    assert crop_box(im, 0.5, 0.5, 0.5, 0.5, 0).size == (100, 50), crop_box(im, 0.5, 0.5, 0.5, 0.5, 0).size
    assert crop_box(im, 0.5, 0.5, 0.5, 0.5, 0.1).size == (110, 55), crop_box(im, 0.5, 0.5, 0.5, 0.5, 0.1).size
    assert crop_box(im, 0.05, 0.5, 0.2, 0.2, 0).size == (30, 20), crop_box(im, 0.05, 0.5, 0.2, 0.2, 0).size
    log('자체 검사 통과')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('step', choices=['download', 'train', 'selftest'])
    ap.add_argument('--zip', default=os.path.join(WORK, 'kfood.zip'), help='받아 둔 kfood.zip 경로')
    ap.add_argument('--per-class', type=int, default=300, help='음식마다 쓸 사진 수 (많을수록 정확하지만 오래 걸림)')
    ap.add_argument('--out', default=OUT, help='결과 파일 (기본: 저장소의 food-vision.json)')
    ap.add_argument('--boxes', default=None,
                    help='74번 라벨 zip(labels_val.zip). 켜면 음식 상자만 잘라 학습한다 (식판 스캔용)')
    ap.add_argument('--extra', nargs='?', const=os.path.join(WORK, 'f74', 'img'), default=None,
                    help='74번 데이터 사진 폴더도 함께 학습 (기본: tools/aihub/f74/img)')
    a = ap.parse_args()
    if a.step == 'selftest':
        selftest()
    elif a.step == 'download':
        download()
    else:
        train(a.zip, a.per_class, a.out, extra=a.extra, boxes=a.boxes)
