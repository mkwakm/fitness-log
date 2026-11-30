"""합성 식판의 칸 특징 → 음식 검출기 머리 (food-detect.json).

make_trays.py가 뽑아 둔 32×32 칸 특징(384차원)에 작은 선형 머리를 얹는다.
  0번 줄 = foodness(이 칸이 음식 안인가, 로지스틱)
  1~4번 줄 = ltrb(칸 중심에서 음식 상자의 왼·위·오른·아래까지, 칸 단위)

  py -3.12 tools/train_detect.py selftest     결과 파일 모양 검사
  py -3.12 tools/train_detect.py train        학습 → food-detect.json + 홀드아웃 채점

학습은 전체배치 뉴턴법/IRLS(numpy)다. 384차원이라 384×384 행렬을 바로 푸는 게
경사하강보다 훨씬 빠르고 정확하다. ltrb는 L1에 가깝게 IRLS로 (튀는 상자에 끌려가지 않게).
"""
import argparse, base64, json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORK = os.path.join(HERE, 'aihub')
EMB = os.path.join(WORK, 'tray-emb')
OUT = os.path.join(ROOT, 'food-detect.json')
MODEL_ID = 'onnx-community/dinov2-small'
SIZE = 448
GRID = 32
PATCH = 14
HOLD_N = 150          # 채점용으로 새로 합성할 장수 (학습에 안 쓴 조각으로)
IOU_HIT = 0.5         # 이만큼 겹치면 같은 음식으로 본다


def log(*a):
    print(*a, flush=True)


def load_parts(limit=0):
    """make_trays가 떨군 part-*.npz를 모아 읽는다."""
    import numpy as np
    if not os.path.isdir(EMB):
        sys.exit(f'{EMB} 가 없어요. 먼저 make_trays.py make 를 돌리세요.')
    files = sorted(f for f in os.listdir(EMB) if f.startswith('part-') and f.endswith('.npz'))
    if limit:
        files = files[:limit]
    if not files:
        sys.exit(f'{EMB} 에 part 파일이 없어요.')
    out = {k: [] for k in ('X', 'f', 'ltrb', 'img', 'lay')}
    for fn in files:
        with np.load(os.path.join(EMB, fn)) as z:
            for k in out:
                out[k].append(z[k])
    got = {k: np.concatenate(v) for k, v in out.items()}
    log(f'part {len(files)}개 · 칸 {len(got["X"]):,}개 · 합성 사진 {len(np.unique(got["img"])):,}장')
    return got


def unit(X, mean):
    import numpy as np
    Z = X - mean
    n = np.linalg.norm(Z, axis=1, keepdims=True)
    np.maximum(n, 1e-6, out=n)
    return Z / n


def logistic_l1_train(X, f, ltrb, pos, iters=10, lr=1.0, wd=1e-3, pos_weight=5.0):
    """foodness는 가중 로지스틱(뉴턴법), ltrb는 양성 칸에서만 L1에 가깝게(IRLS). → (W[5, D], b[5])"""
    import numpy as np
    n, d = X.shape
    A = np.concatenate([X, np.ones((n, 1), np.float32)], 1)       # 마지막 열 = 상수항
    W = np.zeros((5, d + 1), np.float32)
    w0 = np.where(f > 0.5, pos_weight, 1.0).astype(np.float32)    # 양성 칸이 적어서 더 무겁게 본다
    I = np.eye(d + 1, dtype=np.float32) * wd
    I[-1, -1] = 0
    for _ in range(iters):                                        # 뉴턴: (AᵀSA + λI) Δ = Aᵀ(y - p)
        p = 1 / (1 + np.exp(-np.clip(A @ W[0], -30, 30)))
        s = np.maximum(p * (1 - p), 1e-4) * w0
        H = A.T @ (A * s[:, None]) + I * n
        g = A.T @ ((f - p) * w0) - I @ W[0] * n
        W[0] += lr * np.linalg.solve(H, g)
    Ap, T = A[pos], ltrb[pos]
    if len(Ap) > 10:
        for c in range(4):
            w = np.ones(len(Ap), np.float32)
            for _ in range(4):                                    # IRLS: |r| 가중 최소제곱 = L1에 수렴
                H = Ap.T @ (Ap * w[:, None]) + I * len(Ap)
                W[c + 1] = np.linalg.solve(H, Ap.T @ (T[:, c] * w))
                r = np.abs(Ap @ W[c + 1] - T[:, c])
                w = 1.0 / np.maximum(r, 0.25)
    return W[:, :d].copy(), W[:, d].copy()


# ---------- 홀드아웃 채점 (학습에 안 쓴 조각으로 새로 합성한다) ----------
def iou(a, b):
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    i = w * h
    return i / (a[2] * a[3] + b[2] * b[3] - i)


def decode(feat, W, b, mean, foodness, grid=GRID):
    """detect.js의 decodeBoxes와 같은 계산 (numpy로)."""
    import numpy as np
    q = unit(feat, mean)
    z = q @ W[0] + b[0]
    p = 1 / (1 + np.exp(-np.clip(z, -30, 30)))
    out = []
    for i in np.flatnonzero(p > foodness):
        v = np.maximum(0, q[i] @ W[1:].T + b[1:])
        w, h = (v[0] + v[2]) / grid, (v[1] + v[3]) / grid
        if w <= 0 or h <= 0:
            continue
        out.append([((i % grid) + 0.5 - v[0]) / grid, ((i // grid) + 0.5 - v[1]) / grid, w, h, float(p[i])])
    return out


def nms(boxes, thr):
    out = []
    for b in sorted(boxes, key=lambda x: -x[4]):
        if all(iou(o, b) <= thr for o in out):
            out.append(b)
    return out


def holdout_boxes(n=HOLD_N, seed=777):
    """채점용 합성 사진 n장: (feat, 진짜 상자들, 배치 이름). 조각은 학습에 안 쓴 뒤쪽 10%만."""
    import numpy as np
    import random
    sys.path.insert(0, HERE)
    import make_trays as MT
    pieces = MT.load_pieces()
    hold = pieces[int(len(pieces) * MT.TRAIN_FRAC):]
    sess = MT.load_model()
    out = []
    for i in range(n):
        rng = random.Random(seed * 1000003 + i)
        lay = MT.LAYOUTS[i % len(MT.LAYOUTS)]
        try:
            im, boxes = MT.compose(rng, hold, lay)
            hs = sess.run(None, {'pixel_values': MT.prep448(im)[None]})[0]
        except Exception as e:
            log('  채점 건너뜀:', i, e)
            continue
        out.append((hs[0][1:].astype(np.float32), boxes, lay))
        if (i + 1) % 50 == 0:
            log(f'  채점용 {i + 1}/{n}장')
    return out


def score(hold, W, b, mean, foodness=0.5, iou_nms=0.4, max_area=0.8):
    """재현율·정밀도 (배치별로도)."""
    from collections import defaultdict
    tot = defaultdict(lambda: [0, 0, 0])        # 배치 → [맞은 수, 진짜 수, 찾은 수]
    for feat, truth, lay in hold:
        found = [f for f in nms(decode(feat, W, b, mean, foodness), iou_nms) if f[2] * f[3] <= max_area][:8]
        left = list(truth)
        hit = 0
        for f in found:
            best, at = 0, -1
            for j, g in enumerate(left):
                v = iou(f, g)
                if v > best:
                    best, at = v, j
            if best >= IOU_HIT:
                hit += 1
                left.pop(at)
        for key in ('전체', lay):
            tot[key][0] += hit
            tot[key][1] += len(truth)
            tot[key][2] += len(found)
    return tot


def report(tot):
    for key in ['전체'] + sorted(k for k in tot if k != '전체'):
        hit, truth, found = tot[key]
        r = hit / truth if truth else 0
        p = hit / found if found else 0
        log(f'  {key:8s} 재현율 {r:.0%} · 정밀도 {p:.0%} (맞음 {hit} / 진짜 {truth} / 찾음 {found})')
    hit, truth, found = tot['butted']
    return (hit / truth if truth else 0)


def train(out_path=OUT, parts=0, hold_n=HOLD_N):
    import numpy as np
    d = load_parts(parts)
    X = d['X'].astype(np.float32)
    f = d['f'].astype(np.float32)
    ltrb = d['ltrb'].astype(np.float32)
    pos = f > 0.5
    log(f'양성 칸 {pos.sum():,} / {len(f):,} ({pos.mean():.1%})')
    mean = X.mean(0)
    Xu = unit(X, mean)
    del X
    t0 = time.time()
    W, b = logistic_l1_train(Xu, f, ltrb, pos)
    log(f'학습 {time.time() - t0:.0f}초')
    del Xu, ltrb

    log(f'\n채점용 사진 {hold_n}장 합성 (학습에 안 쓴 조각으로)')
    hold = holdout_boxes(hold_n)
    best = None
    for fo in (0.4, 0.5, 0.6, 0.7):
        tot = score(hold, W, b, mean, foodness=fo)
        log(f'\nfoodness {fo}')
        bu = report(tot)
        allr = tot['전체'][0] / max(1, tot['전체'][1])
        allp = tot['전체'][0] / max(1, tot['전체'][2])
        f1 = 2 * allr * allp / max(1e-6, allr + allp)
        if not best or f1 > best[0]:
            best = (f1, fo, bu)
    log(f'\n가장 나은 foodness {best[1]} (F1 {best[0]:.2f}, butted 재현율 {best[2]:.0%})')

    head = {
        'model': MODEL_ID, 'input': SIZE, 'patch': PATCH, 'dim': int(W.shape[1]),
        'trained': time.strftime('%Y-%m-%d'),
        'images': int(len(np.unique(d['img']))),
        'foodness': best[1],
        'mean': [round(float(v), 5) for v in mean],
        'W': base64.b64encode(np.ascontiguousarray(W, dtype='<f4').tobytes()).decode(),
        'b': [round(float(v), 5) for v in b],
    }
    with open(out_path, 'w', encoding='utf-8') as fp:
        json.dump(head, fp, ensure_ascii=False, separators=(',', ':'))
    log(f'\n→ {out_path} ({os.path.getsize(out_path) / 1e6:.2f}MB)')
    if best[2] < 0.6:
        log('⚠️ butted(테두리 없이 맞붙은 반찬) 재현율이 0.6 미만입니다 — 2층 MLP나 B안을 봐야 합니다.')


def selftest():
    import numpy as np
    h = json.load(open(OUT, encoding='utf-8'))
    W = np.frombuffer(base64.b64decode(h['W']), '<f4')
    assert W.size == 5 * h['dim'], W.size
    assert len(h['b']) == 5 and len(h['mean']) == h['dim']
    assert h['model'] == MODEL_ID and h['input'] == SIZE and h['patch'] == PATCH
    assert os.path.getsize(OUT) < 1_000_000, os.path.getsize(OUT)
    log('자체 검사 통과')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('step', choices=['train', 'selftest'])
    ap.add_argument('--out', default=OUT)
    ap.add_argument('--parts', type=int, default=0, help='앞에서 이만큼의 part만 쓴다 (빨리 시험할 때)')
    ap.add_argument('--hold', type=int, default=HOLD_N, help='채점용 합성 장수')
    a = ap.parse_args()
    selftest() if a.step == 'selftest' else train(a.out, a.parts, a.hold)
