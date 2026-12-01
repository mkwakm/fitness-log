"""식판 조건으로 배우면 **진짜 식판**에서 나아지는가 — 전체 재학습(10시간) 전에 작게 먼저 재 본다.

  py -3.12 tools/tray_aug_probe.py --classes 120 --per-class 120

왜 작게 먼저 하나: 합성 식판 조건(해상도·테두리·기울기)을 걸면 AI Hub 사진에서 정확도가 22%p 떨어진다
(tools 쪽 gap 실험). 그런데 **진짜 급식 식판에서는 0/7**이라 떨어지는 폭이 그보다 훨씬 크다 —
시뮬레이션이 실제 차이를 다 설명하지 못한다는 뜻이다. 그러니 "식판처럼 바꿔서 배우면 진짜 식판이 나아진다"는
보장이 없다. 머리 둘을 같은 조건에서 학습해 **진짜 식판 사진으로** 견주고 나서 전체를 돌린다.

  A: 원본(음식 상자로 자른 것)만
  B: 원본 + 식판처럼 바꾼 것

원본 벡터는 f74b-emb.npz에 이미 있으므로 **식판처럼 바꾼 사진만** 새로 숫자로 바꾼다.
중간에 멈춰도 tools/aihub/tray-aug-emb.npz에 쌓이므로 다시 돌리면 이어서 한다.

79번(kfood) 사진은 zip을 지워서 원본이 없다 — 74번 사진만 쓴다(음식 391가지).
"""
import argparse, io, json, os, random, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORK = os.path.join(HERE, 'aihub')
IMG = os.path.join(WORK, 'f74', 'img')
AUG_CACHE = os.path.join(WORK, 'tray-aug-emb.npz')
TRAYS = os.path.join(WORK, 'trays')
TRAY_COLOR = (216, 216, 212)      # 흰 플라스틱/스테인리스 식판

sys.path.insert(0, HERE)
import train_food_vision as TF    # noqa: E402

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


def log(*a):
    print(*a, flush=True)


# ---------- 식판처럼 바꾸기 ----------
def soften(im, px):
    """해상도 낮추기 — 식판 사진에서 한 칸을 잘라 내면 작고 흐리다 (gap 실험에서 제일 큰 요인, -15.7%p)"""
    from PIL import Image
    w, h = im.size
    k = px / max(w, h)
    if k >= 1:
        return im
    small = im.resize((max(8, round(w * k)), max(8, round(h * k))), Image.BICUBIC)
    return small.resize((w, h), Image.BICUBIC)


def border(im, frac):
    """식판 테두리 — 칸을 자르면 흰 식판이 둘레에 같이 들어온다 (-10.7%p, 확신도 보정을 망가뜨린다)"""
    from PIL import Image
    w, h = im.size
    pad = round(min(w, h) * frac)
    out = Image.new('RGB', (w + 2 * pad, h + 2 * pad), TRAY_COLOR)
    out.paste(im, (pad, pad))
    return out


def tilt(im, k):
    """위에서 비스듬히 — 윗변을 좁힌다 (-3.2%p)"""
    import numpy as np
    from PIL import Image
    w, h = im.size
    d = w * k
    src = [(0, 0), (w, 0), (w, h), (0, h)]
    dst = [(d, 0), (w - d, 0), (w, h), (0, h)]
    A, B = [], []
    for (dx, dy), (sx, sy) in zip(dst, src):
        A += [[dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx], [0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]]
        B += [sx, sy]
    co = np.linalg.solve(np.array(A, float), np.array(B, float))
    return im.transform((w, h), Image.PERSPECTIVE, co, Image.BICUBIC, fillcolor=TRAY_COLOR)


def trayify(im, rng):
    """세 가지를 조금씩 흔들어 건다 (늘 같은 세기로 걸면 그 세기에만 맞춰진다)"""
    out = soften(im, rng.randint(64, 110))
    out = border(out, rng.uniform(0.10, 0.28))
    return tilt(out, rng.uniform(0.04, 0.16))


# ---------- 벡터 ----------
def load_cache(path):
    import numpy as np
    if not os.path.exists(path):
        return {}
    with np.load(path, allow_pickle=False) as z:
        return {str(k): v for k, v in zip(z['keys'], z['vecs'])}


def save_cache(path, d):
    import numpy as np
    tmp = path + '.tmp.npz'          # np.savez는 .npz가 없으면 붙인다 — 이름을 미리 맞춰 둔다
    np.savez(tmp, keys=np.array(list(d.keys())), vecs=np.stack(list(d.values())))
    os.replace(tmp, path)


def embed_one(sess, im):
    import numpy as np
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=92)
    a = TF.prep(buf.getvalue())
    hs = sess.run(None, {'pixel_values': a[None]})[0][0]
    return np.concatenate([hs[0], hs[1:].mean(0)]).astype(np.float32)


# ---------- 채점 ----------
def probs(X, W, b, mean, scale):
    # softmax_train이 주는 W는 (dim, 음식수)다 — train_food_vision의 probs를 그대로 쓴다
    return TF.probs(TF.unit(X, mean), W, b, scale)


def report(tag, P, y, labels):
    import numpy as np
    top = P.argsort(1)[:, ::-1]
    ok = top[:, 0] == y
    t3 = np.mean([y[i] in top[i, :3] for i in range(len(y))])
    conf = P.max(1)
    m = conf >= 0.6
    log(f'    {tag:22s} 첫 추측 {ok.mean():6.1%} · 후보 3개 안 {t3:6.1%} · '
        f'0.6 자동 {m.mean():4.0%}(그중 {ok[m].mean() if m.any() else 0:5.1%} 정답)')
    return float(ok.mean())


def real_tray(sess, W, b, mean, scale, labels):
    """진짜 급식 식판 사진: 손으로 잰 상자를 잘라 이름을 맞혀 본다 (이게 진짜 기준이다)"""
    import numpy as np
    from PIL import Image
    path = os.path.join(TRAYS, 'names.json')
    if not os.path.exists(path):
        return None
    names = json.load(open(path, encoding='utf-8'))
    hit = tot = 0
    lines = []
    for fn, v in names.items():
        p = os.path.join(TRAYS, fn)
        if not os.path.exists(p) or not isinstance(v, dict) or not v.get('boxes'):
            continue
        im = Image.open(p).convert('RGB')
        truth = [t for t in v.get('foods', []) if t in labels]       # 어휘에 있는 것만 셀 수 있다
        if not truth:
            continue
        for bx in v['boxes']:
            x0, y0, x1, y1 = bx
            crop = TF.crop_box(im, (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, 0.1)
            P = probs(embed_one(sess, crop)[None], W, b, mean, scale)[0]
            order = P.argsort()[::-1]
            tot += 1
            if labels[order[0]] in truth:
                hit += 1
            lines.append(f'{labels[order[0]]}({P[order[0]]:.2f})')
    return hit, tot, lines


def main(n_classes, per_class, seed=0):
    import numpy as np

    orig = load_cache(os.path.join(WORK, 'f74b-emb.npz'))
    table = json.load(open(os.path.join(WORK, 'f74', 'foods74.json'), encoding='utf-8'))
    by = {}
    for k in orig:
        code = k[len('f74b/'):].split('/')[0]
        info = table.get(code)
        if info:
            by.setdefault(TF.FOOD74_MAP.get(info['name'], info['name']), []).append(k)

    # 진짜 식판에 담겼던 음식은 반드시 넣는다 (그게 채점 기준이다)
    must = []
    tp = os.path.join(TRAYS, 'names.json')
    if os.path.exists(tp):
        for v in json.load(open(tp, encoding='utf-8')).values():
            must += [f for f in (v.get('foods', []) if isinstance(v, dict) else v) if f in by]
    ranked = sorted(by, key=lambda f: -len(by[f]))
    labels = sorted(set(must) | set([f for f in ranked if f not in must][:max(0, n_classes - len(set(must)))]))
    log(f'음식 {len(labels)}가지 (진짜 식판에 담겼던 {sorted(set(must))} 포함)')

    rnd = random.Random(seed)
    train_keys, val_keys = [], []
    for l in labels:
        ks = sorted(by[l])
        rnd.shuffle(ks)
        ks = ks[:per_class]
        cut = max(4, len(ks) // 10)
        val_keys += [(l, k) for k in ks[:cut]]
        train_keys += [(l, k) for k in ks[cut:]]
    log(f'학습 {len(train_keys)}장 · 시험 {len(val_keys)}장')

    boxes = TF.read_boxes(os.path.join(WORK, 'f74', 'labels_val.zip'))
    aug = load_cache(AUG_CACHE)
    todo = [(l, k) for l, k in train_keys + val_keys if k not in aug]
    log(f'식판처럼 바꿔 숫자로 만들 사진 {len(todo)}장 (이미 해 둔 것 {len(aug)}장)')

    if todo:
        from PIL import Image
        sess = TF.load_model()
        t0 = time.time()
        for i, (l, k) in enumerate(todo):
            rest = k[len('f74b/'):]
            path = os.path.join(IMG, rest)
            bx = boxes.get(os.path.splitext(rest)[0])
            if not os.path.exists(path) or not bx:
                continue
            try:
                im = TF.crop_box(Image.open(path).convert('RGB'), *bx)
                aug[k] = embed_one(sess, trayify(im, random.Random(hash(k) & 0xffffffff)))
            except Exception as e:
                log('  건너뜀:', k, e)
            if (i + 1) % 500 == 0:
                save_cache(AUG_CACHE, aug)
                left = (time.time() - t0) / (i + 1) * (len(todo) - i - 1) / 60
                log(f'  {i + 1}/{len(todo)} · 남은 시간 약 {left:.0f}분')
        save_cache(AUG_CACHE, aug)

    sess = TF.load_model()
    idx = {l: i for i, l in enumerate(labels)}
    Xo = np.stack([orig[k] for _, k in train_keys])
    yo = np.array([idx[l] for l, _ in train_keys])
    ok_aug = [(l, k) for l, k in train_keys if k in aug]
    Xa = np.stack([aug[k] for _, k in ok_aug]) if ok_aug else np.zeros((0, Xo.shape[1]), np.float32)
    ya = np.array([idx[l] for l, _ in ok_aug], int)
    Xv = np.stack([orig[k] for _, k in val_keys])
    yv = np.array([idx[l] for l, _ in val_keys])
    vg = [(l, k) for l, k in val_keys if k in aug]
    Xva = np.stack([aug[k] for _, k in vg]) if vg else None
    yva = np.array([idx[l] for l, _ in vg], int)
    log(f'\n학습 원본 {len(Xo)}장 + 식판처럼 {len(Xa)}장 · 시험 원본 {len(Xv)}장 + 식판처럼 {len(vg)}장')

    scale = 20.0
    out = {}
    for tag, X, y in (('A 원본만', Xo, yo), ('B 원본+식판처럼', np.vstack([Xo, Xa]), np.concatenate([yo, ya]))):
        mean = X.mean(0)
        W, b = TF.softmax_train(TF.unit(X, mean), y, len(labels), scale)
        log(f'\n[{tag}]')
        a1 = report('그대로 시험', probs(Xv, W, b, mean, scale), yv, labels)
        a2 = report('식판처럼 바꾼 시험', probs(Xva, W, b, mean, scale), yva, labels) if Xva is not None else None
        rt = real_tray(sess, W, b, mean, scale, labels)
        if rt:
            log(f'    {"진짜 식판 사진":22s} 담긴 음식 맞은 상자 {rt[0]}/{rt[1]} · 찾음: {", ".join(rt[2])}')
        out[tag] = (a1, a2, rt)

    log('\n=== 정리 ===')
    (a1, a2, r1), (b1, b2, r2) = out['A 원본만'], out['B 원본+식판처럼']
    log(f'  그대로 시험:        A {a1:.1%} → B {b1:.1%}  ({(b1 - a1) * 100:+.1f}%p)')
    if a2 is not None:
        log(f'  식판처럼 바꾼 시험: A {a2:.1%} → B {b2:.1%}  ({(b2 - a2) * 100:+.1f}%p)')
    if r1 and r2:
        log(f'  **진짜 식판**:      A {r1[0]}/{r1[1]} → B {r2[0]}/{r2[1]}')
    log('\n판단: 진짜 식판이 안 오르면 전체 재학습(10시간)은 하지 말 것 — 합성 조건이 실제를 못 담은 것이다.')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--classes', type=int, default=120)
    ap.add_argument('--per-class', type=int, default=120)
    ap.add_argument('--seed', type=int, default=0)
    a = ap.parse_args()
    main(a.classes, a.per_class, a.seed)
