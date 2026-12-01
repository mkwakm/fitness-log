"""검출기 학습용 합성 식판·상차림 만들고 칸 특징 뽑기 (식판 스캔).

AI Hub 74번 사진에는 사진마다 접시 상자(class 0)와 음식 상자(class 1)가 있다. 한 장에 음식이 하나뿐이라
식판 사진을 배울 수 없으니, 그 조각들을 오려 식판·상차림을 **합성해서** 음식 상자를 공짜로 얻는다.

  py -3.12 tools/make_trays.py selftest                 자체 검사
  py -3.12 tools/make_trays.py make --preview 12 --out <폴더>   합성 사진 12장과 상자 JSON만 (눈으로 확인)
  py -3.12 tools/make_trays.py make --n 20000           합성 → DINOv2 448 → 칸 특징 (조용히 9시간쯤)

사진 원본과 합성 결과는 커밋하지 않는다(tools/aihub/는 gitignore). AI Hub 데이터는 재배포 금지.
"""
import argparse, io, json, math, os, random, sys, time, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORK = os.path.join(HERE, 'aihub')
F74 = os.path.join(WORK, 'f74')
OUT_DIR = os.path.join(WORK, 'tray-emb')          # part-0000.npz … (한 파일에 다 넣으면 저장할 때마다 2GB를 다시 쓴다)
MODEL_URL = 'https://huggingface.co/onnx-community/dinov2-small/resolve/main/onnx/model_quantized.onnx'
MODEL_ID = 'onnx-community/dinov2-small'
SIZE = 448
GRID = 32
MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)
PER_IMAGE = 128                                    # 장당 남길 칸 수 (양성 전부 + 나머지 무작위)
TRAIN_FRAC = 0.9                                   # 앞 90%의 조각만 학습에 쓴다 (뒤 10%는 채점용 — 같은 원본 사진이 양쪽에 들어가지 않게)
CHUNK = 500                                        # 이만큼 모으면 part 파일로 떨군다
# 배치 비율: 테두리 없이 맞붙은 반찬(butted)이 제일 어렵고 제일 흔하다
LAYOUTS = ['butted'] * 8 + ['tray'] * 5 + ['table'] * 5 + ['single'] * 4 + ['overlap'] * 4 + ['empty'] * 1
LAYOUT_CODES = ['tray', 'table', 'single', 'overlap', 'butted', 'empty']


def log(*a):
    print(*a, flush=True)


# ---------- 재료 ----------
def read_pairs(zip_path):
    """labels_val.zip → [(코드, 파일이름, dish, food)]. dish = class 0, food = class 1 (각각 가장 큰 것)."""
    out = []
    with zipfile.ZipFile(zip_path) as z:
        for n in z.namelist():
            if not n.lower().endswith('.txt') or '/' not in n:
                continue
            best = {}
            for line in z.read(n).decode('utf-8', 'replace').splitlines():
                f = line.split()
                if len(f) < 5 or f[0] not in ('0', '1'):
                    continue
                try:
                    cx, cy, bw, bh = (float(v) for v in f[1:5])
                except ValueError:
                    continue
                if bw <= 0 or bh <= 0:
                    continue
                c = int(f[0])
                if c not in best or bw * bh > best[c][2] * best[c][3]:
                    best[c] = (cx, cy, bw, bh)
            if 1 in best:
                parts = n.rstrip('/').split('/')
                out.append((parts[-2], os.path.splitext(parts[-1])[0], best.get(0), best[1]))
    return out


def load_pieces(limit=0):
    """쓸 수 있는 조각 목록 (사진 파일이 있는 것만)."""
    pairs = read_pairs(os.path.join(F74, 'labels_val.zip'))
    img = os.path.join(F74, 'img')
    code_names = food74_names()
    have = {}
    for code in os.listdir(img):
        folder = os.path.join(img, code)
        if os.path.isdir(folder):
            have[code] = set(os.listdir(folder))
    out = []
    for code, base, dish, food in pairs:
        if code not in have:
            continue
        for ext in ('.jpg', '.jpeg', '.png', '.JPG'):
            if base + ext in have[code]:
                out.append({'path': os.path.join(img, code, base + ext), 'dish': dish, 'food': food,
                            'code': code, 'name': code_names.get(code)})
                break
    out.sort(key=lambda p: p['path'])
    if limit:
        out = out[:limit]
    return out


def _px(box, w, h):
    cx, cy, bw, bh = box
    return (max(0, round((cx - bw / 2) * w)), max(0, round((cy - bh / 2) * h)),
            min(w, round((cx + bw / 2) * w)), min(h, round((cy + bh / 2) * h)))


def feather(cut, rng):
    """가장자리를 부드럽게 오린 RGBA (붙인 자국이 네모로 남지 않게)."""
    from PIL import Image, ImageDraw, ImageFilter
    cw, ch = cut.size
    mask = Image.new('L', (cw, ch), 0)
    pad = max(2, round(min(cw, ch) * 0.06))
    d = ImageDraw.Draw(mask)
    if rng.random() < 0.6:
        d.ellipse((pad, pad, cw - pad, ch - pad), fill=255)
    else:
        d.rounded_rectangle((pad, pad, cw - pad, ch - pad), radius=max(4, round(min(cw, ch) * 0.15)), fill=255)
    out = cut.convert('RGBA')
    out.putalpha(mask.filter(ImageFilter.GaussianBlur(max(2, min(cw, ch) * 0.05))))
    return out


def take_piece(p, kind, rng):
    """조각 하나를 읽는다.
    kind='dish' → 접시째 자른 RGB와 그 안의 음식 상자(조각 기준 0~1)
    kind='food' → 음식만 바짝 자른 RGBA(가장자리 부드럽게)와 상자 [0,0,1,1]
    """
    from PIL import Image, ImageDraw, ImageFilter
    im = Image.open(p['path']).convert('RGB')
    w, h = im.size
    fx0, fy0, fx1, fy1 = _px(p['food'], w, h)
    if fx1 - fx0 < 8 or fy1 - fy0 < 8:
        return None
    if kind == 'food':
        return feather(im.crop((fx0, fy0, fx1, fy1)), rng), [0.0, 0.0, 1.0, 1.0]
    box = p['dish'] or p['food']
    dx0, dy0, dx1, dy1 = _px(box, w, h)
    m = round(min(dx1 - dx0, dy1 - dy0) * 0.05)
    dx0, dy0 = max(0, dx0 - m), max(0, dy0 - m)
    dx1, dy1 = min(w, dx1 + m), min(h, dy1 + m)
    if dx1 - dx0 < 16 or dy1 - dy0 < 16:
        return None
    cut = im.crop((dx0, dy0, dx1, dy1))
    cw, ch = cut.size
    food = [max(0.0, (fx0 - dx0) / cw), max(0.0, (fy0 - dy0) / ch),
            min(1.0, (fx1 - fx0) / cw), min(1.0, (fy1 - fy0) / ch)]
    food[2] = min(food[2], 1 - food[0])
    food[3] = min(food[3], 1 - food[1])
    # 접시 조각도 가장자리를 부드럽게 — 네모난 사진 조각을 그대로 붙이면 "네모 자국"을 찾는 법을 배운다
    return feather(cut, rng), food


def background(rng, pieces):
    """배경: 접시 밖을 늘려 흐리게, 아니면 단색."""
    from PIL import Image, ImageFilter
    if rng.random() < 0.6:
        for _ in range(3):
            p = rng.choice(pieces)
            try:
                im = Image.open(p['path']).convert('RGB')
            except Exception:
                continue
            w, h = im.size
            s = min(w, h) // 3
            if s < 24:
                continue
            x, y = rng.randrange(0, max(1, w - s)), rng.randrange(0, max(1, h - s))
            return im.crop((x, y, x + s, y + s)).resize((SIZE, SIZE), Image.BICUBIC).filter(ImageFilter.GaussianBlur(rng.uniform(4, 12)))
    g = rng.randrange(90, 210)
    return Image.new('RGB', (SIZE, SIZE), (g, g - rng.randrange(0, 12), g - rng.randrange(0, 20)))


def paste(canvas, piece, rect, rng, boxes, names=None, label=None):
    """조각을 rect(픽셀)에 맞춰 붙이고 그 안의 음식 상자를 합성 좌표(0~1)로 적는다.
    names를 주면 상자마다 음식 이름도 같은 순서로 적는다 (정답이 있는 식판 만들기 — bench).
    """
    from PIL import Image
    img, food = piece
    x, y, w, h = rect
    if w < 16 or h < 16:
        return
    iw, ih = img.size
    ar = (iw / ih) / (w / h)
    if ar > 1.6 or ar < 1 / 1.6:            # 너무 늘이면 음식이 음식처럼 안 보인다 — 비율을 지키고 가운데에
        k = min(w / iw, h / ih)
        nw, nh = max(12, round(iw * k)), max(12, round(ih * k))
        x, y, w, h = x + (w - nw) // 2, y + (h - nh) // 2, nw, nh
    img = img.resize((w, h), Image.BICUBIC)
    fx, fy, fw, fh = food                       # 조각 안에서 음식이 차지하는 자리 (0~1)
    if rng.random() < 0.5:
        ang = rng.uniform(-8, 8)
        w0, h0 = w, h
        img = img.rotate(ang, resample=Image.BICUBIC, expand=True)
        w, h = img.size
        fx, fy, fw, fh = rotate_box((fx, fy, fw, fh), ang, w0, h0, w, h)
    canvas.paste(img, (x, y), img)
    bx, by = (x + fx * w) / SIZE, (y + fy * h) / SIZE
    bw, bh = (fw * w) / SIZE, (fh * h) / SIZE
    bx, by = max(0.0, bx), max(0.0, by)
    bw, bh = min(bw, 1 - bx), min(bh, 1 - by)
    if bw > 0.03 and bh > 0.03:
        boxes.append([round(bx, 5), round(by, 5), round(bw, 5), round(bh, 5)])
        if names is not None:
            names.append(label)


def cells_tray(rng):
    """급식 식판: 큰 칸(밥·국) + 반찬 칸 3~4개."""
    cols = rng.choice([3, 4])
    rows = 2
    pad = rng.randrange(8, 24)
    cw = (SIZE - pad * (cols + 1)) // cols
    ch = (SIZE - pad * (rows + 1)) // rows
    out = []
    for r in range(rows):
        for c in range(cols):
            out.append((pad + c * (cw + pad), pad + r * (ch + pad), cw, ch))
    if rng.random() < 0.6:                       # 아래 두 칸을 합쳐 큰 칸으로 (밥·국)
        x, y, w, h = out[cols]
        out = out[:cols] + [(x, y, w * 2 + pad, h)] + out[cols + 2:]
    return out


def compose(rng, pieces, layout, names=None):
    """448×448 한 장과 그 안의 음식 상자들(0~1). names를 주면 상자마다 음식 이름도 적는다(bench)."""
    from PIL import Image, ImageDraw
    canvas = background(rng, pieces).convert('RGB')
    boxes = []
    if layout == 'empty':
        return finish(canvas, rng), boxes
    if layout == 'tray':
        tray = Image.new('RGB', (SIZE, SIZE), (218, 219, 214) if rng.random() < 0.5 else (176, 178, 183))
        canvas.paste(tray, (0, 0))
        d = ImageDraw.Draw(canvas)
        cells = cells_tray(rng)
        for (x, y, w, h) in cells:
            d.rounded_rectangle((x, y, x + w, y + h), radius=10, outline=(140, 142, 146), width=3)
        for (x, y, w, h) in cells:
            if rng.random() < 0.12:              # 빈 칸도 있다
                continue
            n = 2 if rng.random() < 0.45 else 1  # 한 칸에 음식 둘 (사용자의 식판이 그렇다)
            for k in range(n):
                pick = rng.choice(pieces)
                got = take_piece(pick, 'food', rng)
                if not got:
                    continue
                m = round(min(w, h) * 0.06)
                if n == 1:
                    rect = (x + m, y + m, w - 2 * m, h - 2 * m)
                elif w >= h:
                    half = (w - 2 * m) // 2
                    rect = (x + m + k * half, y + m, half, h - 2 * m)
                else:
                    half = (h - 2 * m) // 2
                    rect = (x + m, y + m + k * half, w - 2 * m, half)
                paste(canvas, got, rect, rng, boxes, names, pick.get('name'))
        return finish(canvas, rng), boxes
    if layout == 'butted':
        # 테두리 없이 바짝 맞붙은 반찬 둘셋 — 접시 테두리를 찾는 법을 배우지 않게 하는 게 핵심
        n = rng.choice([2, 2, 3])
        big = rng.randrange(SIZE // 2, SIZE - 40)
        x0 = rng.randrange(0, max(1, SIZE - big))
        y0 = rng.randrange(0, max(1, SIZE - big))
        vertical = rng.random() < 0.5
        step = big // n
        for k in range(n):
            got = take_piece(rng.choice(pieces), 'food', rng)
            if not got:
                continue
            rect = (x0, y0 + k * step, big, step) if vertical else (x0 + k * step, y0, step, big)
            paste(canvas, got, rect, rng, boxes)
        return finish(canvas, rng), boxes
    if layout == 'single':
        got = take_piece(rng.choice(pieces), 'dish', rng)
        if got:
            s = rng.randrange(int(SIZE * 0.55), int(SIZE * 0.95))
            paste(canvas, got, (rng.randrange(0, SIZE - s + 1), rng.randrange(0, SIZE - s + 1), s, s), rng, boxes)
        return finish(canvas, rng), boxes
    # table · overlap: 접시째 늘어놓는다 (상차림)
    n = rng.choice([2, 3, 3, 4, 5])
    spots = []
    for _ in range(n):
        got = take_piece(rng.choice(pieces), 'dish', rng)
        if not got:
            continue
        s = rng.randrange(int(SIZE * 0.25), int(SIZE * 0.5))
        for _try in range(12):
            x, y = rng.randrange(0, SIZE - s + 1), rng.randrange(0, SIZE - s + 1)
            over = max((min(x + s, a + c) - max(x, a)) * (min(y + s, b + d) - max(y, b)) / (s * s)
                       for (a, b, c, d) in spots) if spots else 0
            ok = over <= (0.35 if layout == 'overlap' else 0.0)
            if ok and (layout != 'overlap' or not spots or over > 0.05 or _try > 6):
                spots.append((x, y, s, s))
                paste(canvas, got, (x, y, s, s), rng, boxes)
                break
    return finish(canvas, rng), boxes


def finish(canvas, rng):
    """밝기·대비·그림자·JPEG 노이즈 (휴대폰 사진처럼)."""
    from PIL import Image, ImageEnhance, ImageFilter
    im = ImageEnhance.Brightness(canvas).enhance(rng.uniform(0.75, 1.2))
    im = ImageEnhance.Contrast(im).enhance(rng.uniform(0.8, 1.2))
    if rng.random() < 0.3:
        shade = Image.new('L', (SIZE, SIZE), 0)
        from PIL import ImageDraw
        ImageDraw.Draw(shade).polygon([(rng.randrange(SIZE), 0), (SIZE, rng.randrange(SIZE)), (SIZE, 0)], fill=rng.randrange(40, 110))
        shade = shade.filter(ImageFilter.GaussianBlur(40))
        im = Image.composite(Image.new('RGB', (SIZE, SIZE), (0, 0, 0)), im, shade)
    if rng.random() < 0.5:
        buf = io.BytesIO()
        im.save(buf, 'JPEG', quality=rng.randrange(55, 92))
        im = Image.open(io.BytesIO(buf.getvalue())).convert('RGB')
    return im


# ---------- 칸 목표 ----------
def patch_targets(boxes, grid=GRID, center=0.6):
    """음식 상자 안쪽 가운데 center 비율의 칸만 양성. ltrb = 칸 중심에서 네 변까지(칸 단위)."""
    import numpy as np
    f = np.zeros(grid * grid, np.float32)
    ltrb = np.zeros((grid * grid, 4), np.float32)
    area = np.full(grid * grid, np.inf, np.float32)
    g = (np.arange(grid) + 0.5) / grid
    px = np.tile(g, grid)
    py = np.repeat(g, grid)
    for b in boxes:
        x, y, w, h = [float(v) for v in b]
        cx, cy = x + w / 2, y + h / 2
        inside = (np.abs(px - cx) <= w * center / 2) & (np.abs(py - cy) <= h * center / 2)
        win = inside & (w * h < area)          # 겹치면 작은 상자가 이긴다 (큰 상자에 묻히지 않게)
        if not win.any():
            continue
        area[win] = w * h
        f[win] = 1
        ltrb[win, 0] = (px[win] - x) * grid
        ltrb[win, 1] = (py[win] - y) * grid
        ltrb[win, 2] = (x + w - px[win]) * grid
        ltrb[win, 3] = (y + h - py[win]) * grid
    return f, ltrb, f > 0


# ---------- 모델 ----------
def load_model():
    import onnxruntime as ort
    path = os.path.join(WORK, 'dinov2-small-q8.onnx')
    if not os.path.exists(path):
        import urllib.request
        log('모델 받는 중 (24MB)')
        os.makedirs(WORK, exist_ok=True)
        with urllib.request.urlopen(MODEL_URL) as r, open(path, 'wb') as f:
            f.write(r.read())
    return ort.InferenceSession(path, providers=['CPUExecutionProvider'])


def prep448(im):
    import numpy as np
    a = (np.asarray(im, np.float32) / 255 - np.array(MEAN, np.float32)) / np.array(STD, np.float32)
    return a.transpose(2, 0, 1)


# 조각을 돌리면 캔버스가 커지고 음식도 같이 돈다. 네 모서리를 돌려 새 자리(축에 나란한 상자)를 다시 잰다.
# 예전엔 옛 비율을 그대로 썼다 — 돌린 조각의 상자가 어긋나 학습 라벨에 잡음이 섞였다.
# PIL rotate는 y축이 아래인 화면 좌표에서 **반시계**로 돈다(tools로 실제 재서 확인).
def rotate_box(box, angle, w0, h0, w1, h1):
    fx, fy, fw, fh = box
    t = math.radians(angle)
    cs, sn = math.cos(t), math.sin(t)
    xs, ys = [], []
    for ux, uy in ((fx, fy), (fx + fw, fy), (fx, fy + fh), (fx + fw, fy + fh)):
        dx, dy = ux * w0 - w0 / 2, uy * h0 - h0 / 2
        xs.append((dx * cs + dy * sn) + w1 / 2)
        ys.append((-dx * sn + dy * cs) + h1 / 2)
    return min(xs) / w1, min(ys) / h1, (max(xs) - min(xs)) / w1, (max(ys) - min(ys)) / h1


def food74_names():
    """코드 → 음식 이름 (foods74.json + FOOD74_MAP). 조각에 이름을 달아 **정답이 있는 식판**을 만든다."""
    import json
    sys.path.insert(0, HERE)
    import train_food_vision as TF
    path = os.path.join(F74, 'foods74.json')
    if not os.path.exists(path):
        return {}
    with open(path, encoding='utf-8') as f:
        table = json.load(f)
    return {c: TF.FOOD74_MAP.get(v['name'], v['name']) for c, v in table.items() if v.get('name')}


def bench(n, seed, out_dir):
    """정답(이름+상자)이 있는 합성 식판을 만든다. score_trays.py가 **그대로 읽는 형식**으로 저장한다.

    왜 필요한가: 진짜 급식 식판 사진이 1장뿐이라 이름 정확도를 7개 상자로밖에 못 쟀다.
    한국 급식 식판 공개 데이터는 라벨이 붙은 게 없다(UNIMIB2016은 이탈리아, GIST 연구는 이름을 안 쓴다).
    합성이라 진짜와 같지는 않지만, **머리 둘을 견주는 데는 쓸 수 있고** 수백 장이라 숫자가 흔들리지 않는다.
    진짜 식판 1장은 그대로 최종 확인용으로 남긴다.

    조각은 **뒤 10%(TRAIN_FRAC 밖)만** 쓴다 — 검출기 학습에 쓰인 조각으로 채점하지 않으려고.
    """
    import json
    from PIL import Image  # noqa: F401
    os.makedirs(out_dir, exist_ok=True)
    pieces = [p for p in load_pieces() if p.get('name')]
    # **음식마다** 뒤 10%를 뗀다. 전체 목록의 뒤 10%를 자르면(경로 순이라) 끝쪽 코드만 남아
    # 음식이 34가지뿐인 쉬운 벤치마크가 된다 — 실제로 그랬다.
    by_code = {}
    for q in pieces:
        by_code.setdefault(q['code'], []).append(q)
    hold = [q for v in by_code.values() for q in v[int(len(v) * TRAIN_FRAC):]]
    if not hold:
        sys.exit('조각이 없어요 (tools/aihub/f74)')
    log(f'조각 {len(hold)}개(뒤 {100 - int(TRAIN_FRAC * 100)}%)로 식판 {n}장을 만듭니다')
    out = {}
    for i in range(n):
        rng = random.Random(seed * 7919 + i)
        names = []
        im, boxes = compose(rng, hold, 'tray', names)
        keep = [(b, nm) for b, nm in zip(boxes, names) if nm]
        if len(keep) < 2:
            continue
        fn = f'tray-{i:04d}.jpg'
        im.save(os.path.join(out_dir, fn), 'JPEG', quality=92)
        out[fn] = {
            'foods': sorted({nm for _, nm in keep}),
            # score_trays는 상자를 (x0, y0, x1, y1)로 읽는다
            'boxes': [[round(b[0], 5), round(b[1], 5), round(b[0] + b[2], 5), round(b[1] + b[3], 5)] for b, _ in keep],
            'names': [nm for _, nm in keep],
            '_주': '합성 식판이다 (tools/make_trays.py bench). 진짜 급식 사진이 아니다.',
        }
    with open(os.path.join(out_dir, 'names.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    cnt = sum(len(v['names']) for v in out.values())
    log(f'→ {out_dir} (식판 {len(out)}장 · 음식 {cnt}개 · 가짓수 {len({n for v in out.values() for n in v["names"]})})')


def parts_done(out_dir):
    if not os.path.isdir(out_dir):
        return 0
    return len([f for f in os.listdir(out_dir) if f.startswith('part-') and f.endswith('.npz')])


def images_done(out_dir):
    """이미 숫자로 바꿔 둔 장 수. part 수 x CHUNK로 세면 **어긋난다** — 칸이 안 나와 건너뛴 장이 있고
       마지막 part는 CHUNK보다 작다. 저장해 둔 img 번호에서 읽는다(그래야 이어 해도 안 빠진다)."""
    import numpy as np
    if not os.path.isdir(out_dir):
        return 0
    last = -1
    for fn in sorted(os.listdir(out_dir)):
        if fn.startswith('part-') and fn.endswith('.npz'):
            with np.load(os.path.join(out_dir, fn)) as z:
                if len(z['img']):
                    last = max(last, int(z['img'].max()))
    return last + 1


def make(n, seed, out_dir=OUT_DIR, preview=0, preview_dir=None):
    import numpy as np
    pieces = load_pieces()
    if not preview:
        pieces = pieces[:int(len(pieces) * TRAIN_FRAC)]      # 뒤 10%는 채점용으로 남긴다
    log(f'조각 {len(pieces)}개 (74번 사진 + 상자)')
    if not pieces:
        sys.exit('tools/aihub/f74/img 와 labels_val.zip 이 필요해요 (fetch_food74.py)')
    if preview:
        d = preview_dir or os.path.join(out_dir, 'preview')
        os.makedirs(d, exist_ok=True)
        meta = {}
        for i in range(preview):
            rng = random.Random(seed * 1000003 + i)
            lay = LAYOUTS[i % len(LAYOUTS)]
            im, boxes = compose(rng, pieces, lay)
            name = f'{i:02d}-{lay}.jpg'
            im.save(os.path.join(d, name), quality=92)
            meta[name] = boxes
        with open(os.path.join(d, 'boxes.json'), 'w', encoding='utf-8') as f:
            json.dump(meta, f, ensure_ascii=False, indent=1)
        log(f'→ {d} (사진 {preview}장 + boxes.json)')
        return
    os.makedirs(out_dir, exist_ok=True)
    sess = load_model()
    start = images_done(out_dir)
    if start:
        log(f'이미 해 둔 {start}장은 건너뜁니다')
    buf = {'X': [], 'f': [], 'ltrb': [], 'img': [], 'lay': []}
    t0, pos_all, cell_all = time.time(), 0, 0
    for i in range(start, n):
        rng = random.Random(seed * 1000003 + i)
        lay = LAYOUTS[i % len(LAYOUTS)]
        try:
            im, boxes = compose(rng, pieces, lay)
            hs = sess.run(None, {'pixel_values': prep448(im)[None]})[0]
        except Exception as e:
            log('  건너뜀:', i, e)
            continue
        feat = hs[0][1:]                                   # 맨 앞은 CLS
        if feat.shape[0] != GRID * GRID:
            sys.exit(f'칸이 {feat.shape[0]}개예요 (32×32가 아님) — 448 입력이 맞는지 보세요')
        f, ltrb, pos = patch_targets(boxes)
        idx = list(np.flatnonzero(pos))
        rest = [j for j in range(GRID * GRID) if not pos[j]]
        rng.shuffle(rest)
        idx = (idx + rest)[:PER_IMAGE]
        pos_all += int(pos.sum())
        cell_all += GRID * GRID
        buf['X'].append(feat[idx].astype(np.float16))
        buf['f'].append(f[idx].astype(np.float16))
        buf['ltrb'].append(ltrb[idx].astype(np.float16))
        buf['img'].append(np.full(len(idx), i, np.int32))
        buf['lay'].append(np.full(len(idx), LAYOUT_CODES.index(lay), np.int8))
        if len(buf['X']) >= CHUNK or i == n - 1:
            part = os.path.join(out_dir, f'part-{parts_done(out_dir):04d}.npz')
            np.savez(part, **{k: np.concatenate(v) for k, v in buf.items()})
            buf = {k: [] for k in buf}
            log(f'  {i + 1}/{n} · 양성 칸 {pos_all / max(1, cell_all):.1%} · 남은 시간 약 '
                f'{(time.time() - t0) / max(1, i + 1 - start) * (n - i - 1) / 60:.0f}분 → {os.path.basename(part)}')
    log(f'\n→ {out_dir} (part {parts_done(out_dir)}개) · 양성 칸 비율 {pos_all / max(1, cell_all):.1%}')


# ---------- 자체 검사 ----------
def selftest():
    import numpy as np
    pieces = load_pieces(limit=400)
    assert pieces, '조각이 없어요 (tools/aihub/f74)'
    im, boxes = compose(random.Random(0), pieces, 'tray')
    assert im.size == (SIZE, SIZE) and len(boxes) >= 2, (im.size, len(boxes))
    assert all(0 <= v <= 1 for b in boxes for v in b), boxes
    im2, b2 = compose(random.Random(3), pieces, 'butted')
    assert len(b2) >= 2, b2
    f, ltrb, pos = patch_targets([[0.25, 0.25, 0.5, 0.5]])
    assert pos.sum() > 0 and f[pos].min() == 1 and ltrb[pos].min() >= 0
    assert f.reshape(GRID, GRID)[0, 0] == 0
    # 칸 중심에서 네 변까지 — 가운데 칸은 상자 절반(= 8칸)쯤
    mid = (GRID // 2) * GRID + GRID // 2
    assert abs(ltrb[mid].sum() - 2 * 0.5 * GRID) < 1.0, ltrb[mid]
    assert compose(random.Random(1), pieces, 'empty')[1] == []

    # rotate_box: 실제로 돌린 그림의 알파 상자와 맞아야 한다 (부호를 추측하지 않고 확인한다).
    # **가운데 상자로 재면 안 된다** — 돌려도 거의 안 움직여서 옛 버그(옛 비율 그대로)도 통과한다.
    # 구석 상자가 많이 움직이므로 그걸로 본다.
    from PIL import Image
    for ang in (-8, -3, 0, 5, 8):
        for box in ((0.05, 0.06, 0.3, 0.25), (0.25, 0.3, 0.4, 0.35)):
            w0, h0 = 600, 400          # 크게 재야 픽셀 반올림(1px)이 묻힌다
            mark = Image.new('RGBA', (w0, h0), (0, 0, 0, 0))
            l, t2 = round(box[0] * w0), round(box[1] * h0)
            mark.paste(Image.new('RGBA', (round(box[2] * w0), round(box[3] * h0)), (255, 0, 0, 255)), (l, t2))
            out = mark.rotate(ang, resample=Image.NEAREST, expand=True)
            w1, h1 = out.size
            bb = out.split()[3].getbbox()                  # 실제로 칠해진 자리
            got = rotate_box(box, ang, w0, h0, w1, h1)
            real = (bb[0] / w1, bb[1] / h1, (bb[2] - bb[0]) / w1, (bb[3] - bb[1]) / h1)
            assert all(abs(a - b) < 0.005 for a, b in zip(got, real)), (ang, box, got, real)

    # 이어 하기: 건너뛴 장이 있어도 저장된 img 번호로 센다
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        np.savez(os.path.join(d, 'part-0000.npz'), img=np.array([0, 0, 3, 3], np.int32))
        assert images_done(d) == 4, images_done(d)
    assert images_done(os.path.join(tempfile.gettempdir(), '없는폴더-zzz')) == 0
    # 어떤 배치·어떤 씨앗이어도 상자는 사진 안에 있어야 한다 (붙일 때 자르지 않으면 밖으로 삐져나간다)
    for lay in LAYOUT_CODES:
        for sd in range(6):
            im3, b3 = compose(random.Random(100 + sd), pieces, lay)
            assert im3.size == (SIZE, SIZE)
            for b in b3:
                assert all(0 <= v <= 1 for v in b), (lay, sd, b)
                assert b[0] + b[2] <= 1.0001 and b[1] + b[3] <= 1.0001, (lay, sd, b)
                assert b[2] > 0 and b[3] > 0, (lay, sd, b)
    log('자체 검사 통과')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('step', choices=['make', 'bench', 'selftest'])
    ap.add_argument('--n', type=int, default=20000, help='합성할 장수')
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--preview', type=int, default=0, help='합성 사진 N장과 상자 JSON만 저장하고 끝')
    ap.add_argument('--out', default=None, help='결과 폴더 (기본: tools/aihub/tray-emb)')
    a = ap.parse_args()
    if a.step == 'selftest':
        selftest()
    elif a.step == 'bench':
        bench(a.n if a.n != 20000 else 300, a.seed, a.out or os.path.join(WORK, 'trays-synth'))
    else:
        make(a.n, a.seed, a.out or OUT_DIR, a.preview, a.out if a.preview else None)
