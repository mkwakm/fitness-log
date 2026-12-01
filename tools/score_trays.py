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


# 윈도우 콘솔은 기본이 cp949라 한글이 깨지고 ⚠️ 같은 글자에선 print가 아예 터진다(실제로 났다).
try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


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


def box_iou(a, b):
    """겹친 넓이 / 합친 넓이. 상자는 (x0, y0, x1, y1), 0~1."""
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    i = w * h
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i)


def box_recall(truth, found, thr):
    """담긴 음식 중 **상자가 덮인** 가짓수. found는 [x, y, w, h, score] (detect.js 모양)."""
    fb = [(f[0], f[1], f[0] + f[2], f[1] + f[3]) for f in found]
    return sum(1 for t in truth if any(box_iou(t, f) >= thr for f in fb))


def names_of(v):
    """상자마다의 정답 이름 (합성 식판에만 있다). 있으면 **상자별로** 채점한다 — 담긴 것 아무거나 맞으면
    되는 것보다 엄격하고, 한 식판에 음식이 여덟이면 우연히 맞을 확률이 커서 그게 필요하다."""
    return v.get('names') if isinstance(v, dict) else None


def score_boxes(truth_boxes, truth_names, found, cls_names, thr=0.3):
    """찾은 상자를 가장 많이 겹치는 정답 상자에 붙이고, 그 상자의 이름과 맞는지 센다."""
    fb = [(f[0], f[1], f[0] + f[2], f[1] + f[3]) for f in found]
    hit = 0
    for b, nm in zip(fb, cls_names):
        best, at = 0.0, -1
        for j, t in enumerate(truth_boxes):
            v = box_iou(t, b)
            if v > best:
                best, at = v, j
        if at >= 0 and best >= thr and truth_names[at] == nm:
            hit += 1
    return hit, len(fb)


def foods_of(v):
    """names.json 값: ["이름", …] 또는 {"foods": [...], "boxes": [[x0,y0,x1,y1], …]}"""
    return v['foods'] if isinstance(v, dict) else v


def boxes_of(v):
    return [tuple(b) for b in v.get('boxes', [])] if isinstance(v, dict) else []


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
    hidden = int(d.get('hidden') or 0)          # 두 층이면 W는 5 x hidden, 첫 층이 384 x hidden
    gdim = hidden or d['dim']
    det = {
        'W': np.frombuffer(base64.b64decode(d['W']), '<f4').reshape(5, gdim).copy(),
        'b': np.array(d['b'], np.float32), 'mean': np.array(d['mean'], np.float32), 'dim': d['dim'],
        'W1': np.frombuffer(base64.b64decode(d['W1']), '<f4').reshape(d['dim'], hidden).copy() if hidden else None,
        'b1': np.array(d['b1'], np.float32) if hidden else None,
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
    boxes = TD.nms(TD.decode(feat, det['W'], det['b'], det['mean'], foodness,
                             W1=det['W1'], b1=det['b1']), iou_nms)
    out = unletterbox(boxes, im.size[0], im.size[1], lb)
    return [b for b in out if b[2] * b[3] <= max_area][:8]


def run(foodness, iou_nms, max_area, margin, names, det, cls, sess, show=False):
    from PIL import Image
    sys.path.insert(0, HERE)
    import train_food_vision as TF
    tot = [0, 0, 0, 0, 0, 0]       # 이름 맞음, 담김, 찾은 상자, 상자 대충, 상자 꼭, 손으로 잰 상자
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
        hand = boxes_of(names[fn])
        per_box = names_of(names[fn])
        if per_box and len(per_box) == len(hand):
            # 합성 식판: 상자마다 정답 이름이 있다 → 겹치는 상자의 이름과 맞는지 센다 (엄격)
            hit, found = score_boxes(hand, per_box, boxes, [g[0] for g in got])
            truth = len(per_box)
        else:
            hit, truth, found = score_one(foods_of(names[fn]), [g[0] for g in got])
        tot = [tot[0] + hit, tot[1] + truth, tot[2] + found,
               tot[3] + box_recall(hand, boxes, 0.3), tot[4] + box_recall(hand, boxes, 0.5), tot[5] + len(hand)]
        if show:
            log(f'  {fn}: 담긴 {truth}가지 중 이름까지 맞은 것 {hit}가지 · 찾은 상자 {found}개')
            log(f'    담김: {", ".join(foods_of(names[fn]))}')
            log(f'    찾음: {", ".join(f"{n}({p:.2f})" for n, p in got) or "(없음)"}')
            if hand:
                log(f'    상자: 손으로 잰 {len(hand)}개 중 대충(IoU 0.3) {box_recall(hand, boxes, 0.3)}개 · '
                    f'꼭(IoU 0.5) {box_recall(hand, boxes, 0.5)}개')
    return tot


def embed(sess, data):
    """분류용 224 벡터 (train_food_vision.prep 과 같은 전처리)."""
    import numpy as np
    sys.path.insert(0, HERE)
    import train_food_vision as TF
    h = sess.run(None, {'pixel_values': TF.prep(data)[None]})[0][0]
    return np.concatenate([h[0], h[1:].mean(0)]).astype(np.float32)


def score(sweep=False, apply=False):
    """상자와 이름을 따로 잰다. 상자는 이 기능이 만든 것이고, 이름은 food-vision.json의 몫이다."""
    sys.path.insert(0, HERE)
    import make_trays as MT
    names_path = os.path.join(TRAYS, 'names.json')
    if not os.path.exists(names_path):
        sys.exit(f'{names_path} 이 없어요. {{"사진파일": ["음식 이름", …]}} 로 만들어 주세요.')
    names = json.load(open(names_path, encoding='utf-8'))
    det, cls = load_heads()
    sess = MT.load_model()
    log(f'사진 {len(names)}장 · 음식 {sum(len(foods_of(v)) for v in names.values())}가지 · '
        f'손으로 잰 상자 {sum(len(boxes_of(v)) for v in names.values())}개')
    settings = [(0.3, 0.3, 0.8, 0.1)]      # 진짜 식판 사진으로 고른 값 (--sweep 으로 다시 고른다)
    if sweep:
        settings = [(f, i, 0.8, 0.1) for f in (0.3, 0.4, 0.5, 0.6, 0.7) for i in (0.2, 0.3, 0.4, 0.5)]
    best = None
    for (f, i, a_, m) in settings:
        hit, truth, found, loose, tight, hand = run(f, i, a_, m, names, det, cls, sess, show=not sweep)
        log(f'foodness {f} · iou {i} · 여유 {m}: 상자 {found}개 · '
            f'담긴 음식을 덮은 상자 {loose}/{hand} (꼭 맞음 {tight}/{hand}) · 이름까지 맞음 {hit}/{truth}')
        # 상자 기준으로 고른다 — 이름은 분류기 몫이라 기준값으로 못 고친다
        sc = (loose, tight, -abs(found - max(1, hand)), hit)
        if not best or sc > best[0]:
            best = (sc, f, i, m, found, truth, hand)
    sc, f, i, m, found, truth, hand = best
    log('')
    log(f'가장 나은 값: foodness {f} · iou {i} · 여유 {m} → 상자 {found}개 · '
        f'담긴 음식을 덮은 상자 {sc[0]}/{hand} (꼭 맞음 {sc[1]}/{hand}) · 이름까지 맞음 {sc[3]}/{truth}')
    if hand and sc[0] < 2 / 3 * hand:
        log('⚠️ 담긴 음식의 2/3에 상자가 안 붙습니다 — 설계의 B안(기성 검출기)을 봐야 합니다.')
    if hand and sc[3] < 2 / 3 * truth:
        log('⚠️ 이름이 2/3에 못 미칩니다. 상자가 붙었다면 이건 **분류기**(food-vision.json) 몫이라 '
            '검출기를 바꿔도 안 낫습니다 — 검토 화면에서 사람이 고르게 두는 게 지금의 답입니다.')
    if apply:
        d = json.load(open(DETECT_JSON, encoding='utf-8'))
        d['foodness'], d['iou'] = f, i
        with open(DETECT_JSON, 'w', encoding='utf-8') as fp:
            json.dump(d, fp, ensure_ascii=False, separators=(',', ':'))
        log(f'→ {DETECT_JSON} 의 foodness·iou 를 {f}·{i} 로 적었습니다.')
        log('  detect.js의 DETECT는 안 고쳐도 됩니다 — 머리에 적힌 값이 읽을 때 DETECT를 덮습니다'
            '(parseDetectHead). DETECT의 기본값은 머리가 없을 때만 씁니다.')


def selftest():
    assert box_iou((0, 0, 1, 1), (0, 0, 1, 1)) == 1
    assert box_iou((0, 0, 0.5, 1), (0.5, 0, 1, 1)) == 0            # 맞붙었을 뿐 안 겹친다
    assert round(box_iou((0, 0, 1, 1), (0, 0, 0.5, 1)), 3) == 0.5
    assert box_recall([(0, 0, .5, .5), (.5, .5, 1, 1)], [(0, 0, .5, .5, 1)], 0.5) == 1
    assert box_recall([(0, 0, .5, .5)], [(0, 0, .5, .5, 1), (0, 0, .5, .5, 1)], 0.5) == 1   # 둘이 덮어도 하나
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
    ap.add_argument('--apply', action='store_true', help='가장 나은 foodness·iou 를 food-detect.json에 적는다')
    ap.add_argument('--dir', default=None, help='채점할 사진 폴더 (기본: tools/aihub/trays). 합성 식판은 trays-synth')
    a = ap.parse_args()
    if a.dir:
        TRAYS = os.path.abspath(a.dir)
    selftest() if a.step == 'selftest' else score(a.sweep, a.apply)
