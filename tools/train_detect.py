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


def _runs(sorted_ids):
    """정렬된 id 배열에서 같은 값이 이어지는 구간들의 (시작, 끝)."""
    import numpy as np
    cut = np.flatnonzero(np.diff(sorted_ids)) + 1
    starts = np.concatenate([[0], cut])
    ends = np.concatenate([cut, [len(sorted_ids)]])
    return starts, ends


def unit(X, mean):
    import numpy as np
    Z = X - mean
    n = np.linalg.norm(Z, axis=1, keepdims=True)
    np.maximum(n, 1e-6, out=n)
    return Z / n


def logistic_l1_train(X, f, ltrb, pos, iters=10, lr=1.0, wd=1e-3, pos_weight=1.0, weight=None):
    """foodness는 가중 로지스틱(뉴턴법), ltrb는 양성 칸에서만 L1에 가깝게(IRLS). → (W[5, D], b[5])

    weight: 칸마다의 가중치. make_trays가 양성 칸은 전부, 음성 칸은 일부만 남기므로
    그대로 배우면 "거의 다 음식"으로 본다(표본의 62%가 양성인데 실제는 8.6%). 음성 칸에
    버린 몫만큼 무게를 돌려주는 보정이 필요하다 — train()이 만들어 넘긴다."""
    import numpy as np
    n, d = X.shape
    A = np.concatenate([X, np.ones((n, 1), np.float32)], 1)       # 마지막 열 = 상수항
    W = np.zeros((5, d + 1), np.float32)
    w0 = (np.ones(n, np.float32) if weight is None else weight.astype(np.float32)).copy()
    w0[f > 0.5] *= pos_weight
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


def mlp_train(X, f, ltrb, pos, weight, hidden=128, epochs=24, batch=4096, lr=3e-3, seed=0, reg=1e-5):
    """384 → hidden → 5 두 층. 선형으로는 상자가 헐거워서(칸마다 네 변까지를 꽤 다르게 본다) 한 층 더 둔다.
    foodness는 가중 BCE, ltrb는 양성 칸에서만 smooth-L1. → (W1[D, H], b1[H], W2[5, H], b2[5])"""
    import numpy as np
    rng = np.random.default_rng(seed)
    n, d = X.shape
    W1 = (rng.standard_normal((d, hidden)) * np.sqrt(2 / d)).astype(np.float32)
    b1 = np.zeros(hidden, np.float32)
    W2 = np.zeros((5, hidden), np.float32)
    b2 = np.zeros(5, np.float32)
    ms = [np.zeros_like(v) for v in (W1, b1, W2, b2)]
    vs = [np.zeros_like(v) for v in (W1, b1, W2, b2)]
    step = 0
    wsum = weight.sum()
    for ep in range(epochs):
        order = rng.permutation(n)
        loss_sum, seen = 0.0, 0
        for i in range(0, n, batch):
            idx = order[i:i + batch]
            x, y, t, m, w = X[idx], f[idx], ltrb[idx], pos[idx], weight[idx]
            h = x @ W1 + b1
            a = np.maximum(h, 0)
            z = a @ W2.T + b2
            p = 1 / (1 + np.exp(-np.clip(z[:, 0], -30, 30)))
            gz = np.zeros_like(z)
            gz[:, 0] = (p - y) * w / max(1e-6, w.sum())              # 가중 BCE
            loss_sum += float(np.sum(w * -(y * np.log(p + 1e-7) + (1 - y) * np.log(1 - p + 1e-7))))
            seen += float(w.sum())
            npos = max(1, int(m.sum()))
            r = z[:, 1:] - t
            g = np.clip(r, -1, 1) / npos                             # smooth-L1 (|r|>1이면 기울기 1)
            g[~m] = 0
            gz[:, 1:] = g
            gA = gz @ W2
            gA[h <= 0] = 0
            grads = [x.T @ gA + reg * W1, gA.sum(0), gz.T @ a + reg * W2, gz.sum(0)]
            step += 1
            for k, (prm, gr) in enumerate(zip((W1, b1, W2, b2), grads)):
                ms[k] = 0.9 * ms[k] + 0.1 * gr
                vs[k] = 0.999 * vs[k] + 0.001 * gr * gr
                prm -= lr * (ms[k] / (1 - 0.9 ** step)) / (np.sqrt(vs[k] / (1 - 0.999 ** step)) + 1e-8)
        if ep % 4 == 0 or ep == epochs - 1:
            log(f'  {ep + 1}/{epochs} 에폭 · foodness 손실 {loss_sum / max(1e-6, seen):.4f}')
    return W1, b1, W2, b2


# ---------- 홀드아웃 채점 (학습에 안 쓴 조각으로 새로 합성한다) ----------
def iou(a, b):
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    i = w * h
    return i / (a[2] * a[3] + b[2] * b[3] - i)


def decode(feat, W, b, mean, foodness, grid=GRID, W1=None, b1=None):
    """detect.js의 decodeBoxes와 같은 계산 (numpy로). W1이 있으면 두 층."""
    import numpy as np
    q = unit(feat, mean)
    if W1 is not None:
        q = np.maximum(q @ W1 + b1, 0)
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
    """겹치는 상자를 솎아 내되, 솎인 상자를 버리지 않고 **점수로 가중 평균**해 남은 상자를 고친다.
    한 음식에 칸이 여럿 걸리는데 칸마다 네 변까지의 거리를 조금씩 다르게 본다 — 평균이 훨씬 정확하다."""
    out, acc = [], []
    for bx in sorted(boxes, key=lambda x: -x[4]):
        at = -1
        for i, o in enumerate(out):
            if iou(o, bx) > thr:
                at = i
                break
        if at < 0:
            out.append(list(bx))
            acc.append([bx[0] * bx[4], bx[1] * bx[4], bx[2] * bx[4], bx[3] * bx[4], bx[4]])
        else:
            a = acc[at]
            for k in range(4):
                a[k] += bx[k] * bx[4]
            a[4] += bx[4]
            out[at][:4] = [a[k] / a[4] for k in range(4)]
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


def match(found, truth, thr):
    """찾은 상자를 진짜 상자에 하나씩 붙인다 (겹침이 thr 이상일 때만)."""
    left = list(truth)
    hit = 0
    for f in found:
        best, at = 0, -1
        for j, g in enumerate(left):
            v = iou(f, g)
            if v > best:
                best, at = v, j
        if best >= thr:
            hit += 1
            left.pop(at)
    return hit


def score(hold, W, b, mean, foodness=0.5, iou_nms=0.4, max_area=0.8, W1=None, b1=None):
    """재현율·정밀도 (배치별로도). 느슨한 겹침(0.3)도 함께 — 자리가 문제인지 찾기가 문제인지 보려고."""
    from collections import defaultdict
    tot = defaultdict(lambda: [0, 0, 0, 0])     # 배치 → [맞은 수, 진짜 수, 찾은 수, 느슨하게 맞은 수]
    for feat, truth, lay in hold:
        found = [f for f in nms(decode(feat, W, b, mean, foodness, W1=W1, b1=b1), iou_nms) if f[2] * f[3] <= max_area][:8]
        hit = match(found, truth, IOU_HIT)
        loose = match(found, truth, 0.3)
        for key in ('전체', lay):
            tot[key][0] += hit
            tot[key][1] += len(truth)
            tot[key][2] += len(found)
            tot[key][3] += loose
    return tot


def report(tot):
    for key in ['전체'] + sorted(k for k in tot if k != '전체'):
        hit, truth, found, loose = tot[key]
        r = hit / truth if truth else 0
        p = hit / found if found else 0
        lr_ = loose / truth if truth else 0
        log(f'  {key:8s} 재현율 {r:.0%} (느슨 {lr_:.0%}) · 정밀도 {p:.0%} (맞음 {hit} / 진짜 {truth} / 찾음 {found})')
    hit, truth, found, loose = tot['butted']
    return (hit / truth if truth else 0)


def train(out_path=OUT, parts=0, hold_n=HOLD_N, mode='both'):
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
    # 표본 보정: 장마다 양성 칸은 전부 남기고 음성 칸은 일부만 남겼다. 음성 칸 하나가
    # 버려진 칸 (1024 - 양성) / 남긴 음성 개만큼을 대표한다 — 안 돌려주면 "거의 다 음식"이 된다.
    img = d['img']
    order = np.argsort(img, kind='stable')
    weight = np.ones(len(f), np.float32)
    for i0, i1 in zip(*_runs(img[order])):
        rows = order[i0:i1]
        npos = int(pos[rows].sum())
        nneg = len(rows) - npos
        if nneg > 0:
            weight[rows[~pos[rows]]] = (GRID * GRID - npos) / nneg
    log(f'음성 칸 가중치 평균 {weight[~pos].mean():.1f} (표본에서 버린 몫)')

    cands = []
    if mode in ('linear', 'both'):
        t0 = time.time()
        W, b = logistic_l1_train(Xu, f, ltrb, pos, weight=weight)
        log(f'1층 학습 {time.time() - t0:.0f}초')
        cands.append(('1층', W, b, None, None))
    if mode in ('mlp', 'both'):
        t0 = time.time()
        W1, b1, W2, b2 = mlp_train(Xu, f, ltrb, pos, weight)
        log(f'2층 학습 {time.time() - t0:.0f}초')
        cands.append(('2층', W2, b2, W1, b1))
    del Xu, ltrb

    log('')
    log(f'채점용 사진 {hold_n}장 합성 (학습에 안 쓴 조각으로)')
    hold = holdout_boxes(hold_n)
    best = None
    for (name, W, b, W1, b1) in cands:
        for fo in (0.3, 0.4, 0.5, 0.6):
            for iu in (0.3, 0.45, 0.6):
                tot = score(hold, W, b, mean, foodness=fo, iou_nms=iu, W1=W1, b1=b1)
                log('')
                log(f'{name} · foodness {fo} · iou {iu}')
                bu = report(tot)
                allr = tot['전체'][0] / max(1, tot['전체'][1])
                allp = tot['전체'][0] / max(1, tot['전체'][2])
                f1 = 2 * allr * allp / max(1e-6, allr + allp)
                if not best or f1 > best[0]:
                    best = (f1, fo, bu, iu, name, W, b, W1, b1)
    f1, fo, bu, iu, name, W, b, W1, b1 = best
    log('')
    log(f'가장 나은 것: {name} · foodness {fo} · iou {iu} (F1 {f1:.2f}, butted 재현율 {bu:.0%})')

    head = {
        'model': MODEL_ID, 'input': SIZE, 'patch': PATCH, 'dim': int(mean.shape[0]),
        'trained': time.strftime('%Y-%m-%d'),
        'images': int(len(np.unique(d['img']))),
        'foodness': fo, 'iou': iu,
        'mean': [round(float(v), 5) for v in mean],
        'W': base64.b64encode(np.ascontiguousarray(W, dtype='<f4').tobytes()).decode(),
        'b': [round(float(v), 5) for v in b],
    }
    if W1 is not None:                      # 두 층이면 첫 층도 (W는 두 번째 층 5×hidden)
        head['hidden'] = int(W1.shape[1])
        head['W1'] = base64.b64encode(np.ascontiguousarray(W1, dtype='<f4').tobytes()).decode()
        head['b1'] = [round(float(v), 5) for v in b1]
    with open(out_path, 'w', encoding='utf-8') as fp:
        json.dump(head, fp, ensure_ascii=False, separators=(',', ':'))
    log('')
    log(f'→ {out_path} ({os.path.getsize(out_path) / 1e6:.2f}MB)')
    if bu < 0.6:
        log('⚠️ butted(테두리 없이 맞붙은 반찬) 재현율이 0.6 미만입니다 — 데이터를 더 쌓거나 B안을 봐야 합니다.')


def selftest():
    import numpy as np
    h = json.load(open(OUT, encoding='utf-8'))
    W = np.frombuffer(base64.b64decode(h['W']), '<f4')
    gdim = h.get('hidden', h['dim'])
    assert W.size == 5 * gdim, W.size
    if 'hidden' in h:
        W1 = np.frombuffer(base64.b64decode(h['W1']), '<f4')
        assert W1.size == h['dim'] * h['hidden'] and len(h['b1']) == h['hidden']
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
    ap.add_argument('--mode', choices=['linear', 'mlp', 'both'], default='both', help='1층·2층·둘 다 해 보고 나은 쪽')
    a = ap.parse_args()
    selftest() if a.step == 'selftest' else train(a.out, a.parts, a.hold, a.mode)
