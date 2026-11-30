"""진짜 식판·상차림 사진으로 채점한다 (합성에서만 잘 되는 게 아닌지).

detect.js와 같은 길을 Python으로 다시 그린다: 448 레터박스 → 검출기 머리 → NMS → 상자마다 잘라 224 분류.

  py -3.12 tools/score_trays.py selftest                     채점 기준 검사
  py -3.12 tools/score_trays.py score                        tools/aihub/trays 의 사진을 채점
  py -3.12 tools/score_trays.py score --sweep                 기준값(foodness·iou·여유)을 몇 가지로 돌려 비교

재료: tools/aihub/trays/<사진> 과 tools/aihub/trays/names.json = {"파일이름": ["불고기", "쌀밥", …]}
      (커밋하지 않는다 — 내 사진이고 AI Hub 사진은 재배포 금지)
"""
import argparse, base64, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TRAYS = os.path.join(HERE, 'aihub', 'trays')
DETECT_JSON = os.path.join(ROOT, 'food-detect.json')
VISION_JSON = os.path.join(ROOT, 'food-vision.json')
SIZE = 448
GRID = 32


def log(*a):
    print(*a, flush=True)


def score_one(truth, found):
    """(맞은 수, 담긴 수, 찾은 수). 이름이 **같을 때만** 맞다고 센다.
    같은 음식이 둘 담겼는데 하나만 찾았으면 하나만 맞은 것."""
    left = list(truth)
    hit = 0
    for name in found:
        if name in left:
            left.remove(name)
            hit += 1
    return hit, len(truth), len(found)


# ---------- detect.js와 같은 길 ----------
def letterbox_img(im, size=SIZE):
    from PIL import Image
    w, h = im.size
    scale = size / max(w, h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    out = Image.new('RGB', (size, size), (124, 116, 104))      # 여백은 ImageNet 평균색
    out.paste(im.resize((nw, nh), Image.BICUBIC), ((size - nw) // 2, (size - nh) // 2))
    return out, ((size - nw) / 2, (size - nh) / 2, scale)


def unletterbox(boxes, w, h, lb, size=SIZE):
    dw, dh, scale = lb
    iw, ih = w * scale, h * scale
    cut = lambda v: max(0.0, min(1.0, v))
    out = []
    for b in boxes:
        x, y = cut((b[0] * size - dw) / iw), cut((b[1] * size - dh) / ih)
        x2, y2 = cut(((b[0] + b[2]) * size - dw) / iw), cut(((b[1] + b[3]) * size - dh) / ih)
        if x2 - x > 0 and y2 - y > 0:
            out.append([x, y, x2 - x, y2 - y, b[4]])
    return out


def load_heads():
    import numpy as np
    if not os.path.exists(DETECT_JSON):
        sys.exit(f'{DETECT_JSON} 이 없어요. 먼저 train_detect.py 를 돌리세요.')
    d = json.load(open(DETECT_JSON, encoding='utf-8'))
    det = {
        'W': np.frombuffer(base64.b64decode(d['W']), '<f4').reshape(5, d['dim']).copy(),
        'b': np.array(d['b'], np.float32), 'mean': np.array(d['mean'], np.float32), 'dim': d['dim'],
    }
    v = json.load(open(VISION_JSON, encoding='utf-8'))
    cls = {
        'labels': v['labels'], 'dim': v['dim'], 'scale': v['scale'],
        'W': np.frombuffer(base64.b64decode(v['W']), '<f4').reshape(len(v['labels']), v['dim']).copy(),
        'b': np.array(v['b'], np.float32), 'mean': np.array(v['mean'], np.float32),
    }
    return det, cls


def classify(vec, cls):
    import numpy as np
    z = vec - cls['mean']
    z = z / max(1e-6, float(np.linalg.norm(z)))
    logits = cls['scale'] * (cls['W'] @ z) + cls['b']
    e = np.exp(logits - logits.max())
    p = e / e.sum()
    i = int(p.argmax())
    return cls['labels'][i], float(p[i])


def find_boxes(sess, im, det, foodness, iou_nms, max_area):
    import numpy as np
    sys.path.insert(0, HERE)
    import make_trays as MT
    import train_detect as TD
    lb_im, lb = letterbox_img(im)
    hs = sess.run(None, {'pixel_values': MT.prep448(lb_im)[None]})[0]
    feat = hs[0][1:].astype(np.float32)
    boxes = TD.nms(TD.decode(feat, det['W'], det['b'], det['mean'], foodness), iou_nms)
    out = unletterbox(boxes, im.size[0], im.size[1], lb)
    return [b for b in out if b[2] * b[3] <= max_area][:8]


def run(foodness, iou_nms, max_area, margin, names, det, cls, sess, show=False):
    from PIL import Image
    sys.path.insert(0, HERE)
    import train_food_vision as TF
    tot = [0, 0, 0]
    for fn in sorted(names):
        path = os.path.join(TRAYS, fn)
        if not os.path.exists(path):
            continue
        im = Image.open(path).convert('RGB')
        boxes = find_boxes(sess, im, det, foodness, iou_nms, max_area)
        got = []
        for b in boxes:
            cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
            crop = TF.crop_box(im, cx, cy, b[2], b[3], margin)
            import io as _io
            buf = _io.BytesIO()
            crop.save(buf, 'JPEG', quality=92)
            vec = embed(sess, buf.getvalue())
            name, p = classify(vec, cls)
            got.append((name, p))
        hit, truth, found = score_one(names[fn], [g[0] for g in got])
        tot = [tot[0] + hit, tot[1] + truth, tot[2] + found]
        if show:
            log(f'  {fn}: 담긴 {truth}가지 중 {hit}가지 · 찾은 상자 {found}개')
            log(f'    담김: {", ".join(names[fn])}')
            log(f'    찾음: {", ".join(f"{n}({p:.2f})" for n, p in got) or "(없음)"}')
    return tot


def embed(sess, data):
    """분류용 224 벡터 (train_food_vision.prep 과 같은 전처리)."""
    import numpy as np
    sys.path.insert(0, HERE)
    import train_food_vision as TF
    h = sess.run(None, {'pixel_values': TF.prep(data)[None]})[0][0]
    return np.concatenate([h[0], h[1:].mean(0)]).astype(np.float32)


def score(sweep=False):
    sys.path.insert(0, HERE)
    import make_trays as MT
    names_path = os.path.join(TRAYS, 'names.json')
    if not os.path.exists(names_path):
        sys.exit(f'{names_path} 이 없어요. {{"사진파일": ["음식 이름", …]}} 로 만들어 주세요.')
    names = json.load(open(names_path, encoding='utf-8'))
    det, cls = load_heads()
    sess = MT.load_model()
    log(f'사진 {len(names)}장 · 음식 {sum(len(v) for v in names.values())}가지')
    settings = [(0.4, 0.4, 0.8, 0.1)]
    if sweep:
        settings = [(f, i, 0.8, m) for f in (0.3, 0.4, 0.5, 0.6) for i in (0.3, 0.4, 0.5) for m in (0.05, 0.1, 0.2)]
    best = None
    for (f, i, a, m) in settings:
        hit, truth, found = run(f, i, a, m, names, det, cls, sess, show=not sweep)
        rate = hit / max(1, truth)
        log(f'foodness {f} · iou {i} · 여유 {m}: 담긴 음식의 {rate:.0%}를 맞게 찾음 ({hit}/{truth}, 상자 {found}개)')
        if not best or rate > best[0]:
            best = (rate, f, i, a, m)
    log(f'\n가장 나은 값: foodness {best[1]} · iou {best[2]} · 여유 {best[4]} → {best[0]:.0%}')
    if best[0] < 2 / 3:
        log('⚠️ 담긴 음식의 2/3에 못 미칩니다 — 설계의 B안(기성 검출기)을 봐야 합니다.')


def selftest():
    assert score_one(['불고기', '쌀밥'], ['불고기', '김치']) == (1, 2, 2)
    assert score_one(['불고기'], []) == (0, 1, 0)
    assert score_one(['김치', '김치'], ['김치']) == (1, 2, 1)
    assert score_one([], ['김치']) == (0, 0, 1)
    assert score_one(['김치'], ['김치', '김치']) == (1, 1, 2)
    log('자체 검사 통과')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('step', choices=['score', 'selftest'])
    ap.add_argument('--sweep', action='store_true', help='기준값을 여러 가지로 돌려 비교')
    a = ap.parse_args()
    selftest() if a.step == 'selftest' else score(a.sweep)
