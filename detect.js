// 식판·상차림 사진에서 음식 상자를 찾는다 (사진 한 장 → 음식 여럿).
// 새 모델을 받지 않는다: vision.js가 쓰는 DINOv2-small을 448px로 한 번 더 돌려 32×32 칸 특징(384차원)을 얻고,
// 그 위에 작은 선형 머리(food-detect.json, 1MB 미만)로 칸마다 "음식인가(foodness) · 네 변까지 거리(ltrb)"를 낸다.
// 상자는 vision.js의 recognize 경로로 이름을 정하고, app.js의 검토 화면에서 사람이 고친다.
const DETECT = {
  url: self.DETECT_HEAD_URL ?? 'food-detect.json',
  input: 448,          // 14px 조각 → 32×32 칸
  foodness: 0.3,       // 이 값을 넘는 칸만 상자로 (진짜 식판 사진으로 고름 — tools/score_trays.py)
  iou: 0.3,            // 이만큼 겹치면 같은 음식으로 보고 평균 낸다
  max: 8,              // 한 사진에서 찾을 최대 가지 수
  maxArea: 0.8,        // 사진의 80%를 넘게 덮는 상자는 버린다 (식판 전체를 음식 하나로 잡는 흔한 실패)
};

let detectHead;        // undefined = 아직 안 읽음, null = 없음
// 받은 JSON을 쓸 수 있는 모양으로. 안 맞으면 null — 다시 받아도 그대로라 그때는 기억해도 된다.
function parseDetectHead(h) {
  try {
    const dim = Number(h?.dim);
    if (h?.input !== DETECT.input || !dim || !Array.isArray(h.mean) || h.mean.length !== dim || !Array.isArray(h.b)) return null;
    const f32 = (b64) => new Float32Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    const hidden = Number(h.hidden) || 0;                 // 두 층이면 첫 층의 폭
    const gdim = hidden || dim;
    const W = f32(h.W);
    if (W.length !== 5 * gdim) return null;               // 0번 줄 = foodness, 1~4번 = ltrb
    let W1 = null;
    if (hidden) {
      if (!h.W1 || !Array.isArray(h.b1) || h.b1.length !== hidden) return null;
      W1 = f32(h.W1);
      if (W1.length !== dim * hidden) return null;
    }
    // 학습이 홀드아웃으로 고른 기준값이 적혀 있으면 그걸 쓴다 (DETECT의 기본값은 머리가 없을 때용)
    if (typeof h.foodness === 'number') DETECT.foodness = h.foodness;
    if (typeof h.iou === 'number') DETECT.iou = h.iou;
    return { dim, gdim, hidden, W, b: h.b, W1, b1: h.b1, mean: Float32Array.from(h.mean) };
  } catch {
    return null;
  }
}

let detectHeadP = null;   // 받는 중인 약속. 사진을 잇따라 고르면 겹쳐 불리므로 한 번만 받는다

async function loadDetectHead() {
  if (detectHead !== undefined) return detectHead;
  if (!DETECT.url) return (detectHead = null);
  // **못 받은 것은 기억하지 않는다.** 예전엔 받기 전에 null을 박아 둬서, 한 번 끊기면
  // (지하철·비행기 모드) 그 세션 내내 검출기가 꺼진 채였다. 다음 사진에서 다시 받아 본다.
  detectHeadP ??= (async () => {
    try {
      const res = await fetch(DETECT.url);
      if (!res.ok) throw new Error(String(res.status));
      detectHead = parseDetectHead(await res.json());     // 모양이 틀리면 null로 굳는다
    } catch { /* 없거나 못 받았다 — undefined 그대로 두어 다음에 다시 받는다 */ }
    detectHeadP = null;
    return detectHead ?? null;
  })();
  return detectHeadP;
}

// 긴 변을 size에 맞추고 짧은 쪽 여백은 가운데로 (사진을 찌그러뜨리지 않는다)
function letterbox(w, h, size) {
  const scale = size / Math.max(w, h);
  return { dw: (size - w * scale) / 2, dh: (size - h * scale) / 2, scale };
}

// 칸 특징 → 상자 목록 (레터박스 정사각형 기준 0~1)
function decodeBoxes(feat, head, grid) {
  const d = head.dim, gd = head.gdim ?? d, out = [];
  const q = new Float32Array(d), g = head.W1 ? new Float32Array(gd) : q;
  const row = (c) => {
    let s = head.b[c] || 0;
    for (let k = 0; k < gd; k++) s += head.W[c * gd + k] * g[k];
    return s;
  };
  for (let i = 0; i < grid * grid; i++) {
    let n = 0;
    for (let k = 0; k < d; k++) { q[k] = feat[i * d + k] - head.mean[k]; n += q[k] * q[k]; }
    n = Math.sqrt(n);
    if (n > 0) for (let k = 0; k < d; k++) q[k] /= n;     // 학습 때와 같은 unit(x, mean)
    if (head.W1) {                                        // 두 층: g = relu(W1ᵀq + b1), W1은 (dim × hidden)
      for (let j = 0; j < gd; j++) g[j] = head.b1[j];
      for (let k = 0; k < d; k++) {
        const v = q[k];
        if (v === 0) continue;
        const off = k * gd;
        for (let j = 0; j < gd; j++) g[j] += v * head.W1[off + j];
      }
      for (let j = 0; j < gd; j++) if (g[j] < 0) g[j] = 0;
    }
    const score = 1 / (1 + Math.exp(-row(0)));
    if (!(score > DETECT.foodness)) continue;
    const v = [row(1), row(2), row(3), row(4)].map((x) => Math.max(0, x));   // 칸 중심에서 왼·위·오른·아래
    const w = (v[0] + v[2]) / grid, h = (v[1] + v[3]) / grid;
    if (!(w > 0) || !(h > 0)) continue;
    out.push({ x: ((i % grid) + 0.5 - v[0]) / grid, y: (Math.floor(i / grid) + 0.5 - v[1]) / grid, w, h, score });
  }
  return out;
}

function iouOf(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / (a.w * a.h + b.w * b.h - i);
}

// 겹치는 상자를 솎아 내되, 솎인 상자를 버리지 않고 **점수로 가중 평균**해 남은 상자를 고친다.
// 한 음식에 칸이 여럿 걸리는데 칸마다 네 변까지의 거리를 조금씩 다르게 본다 — 평균이 훨씬 정확하다
// (합성 식판 채점에서 상자가 헐거운 게 가장 큰 실패였다). tools/train_detect.py의 nms와 같은 계산.
function nmsBoxes(boxes, iou) {
  const out = [], acc = [];
  for (const b of [...boxes].sort((p, q) => q.score - p.score)) {
    let at = -1;
    for (let i = 0; i < out.length; i++) {
      if (iouOf(out[i], b) > iou) { at = i; break; }
    }
    if (at < 0) {
      out.push({ ...b });
      acc.push([b.x * b.score, b.y * b.score, b.w * b.score, b.h * b.score, b.score]);
    } else {
      const a = acc[at];
      a[0] += b.x * b.score; a[1] += b.y * b.score; a[2] += b.w * b.score; a[3] += b.h * b.score; a[4] += b.score;
      out[at].x = a[0] / a[4]; out[at].y = a[1] / a[4]; out[at].w = a[2] / a[4]; out[at].h = a[3] / a[4];
    }
  }
  return out;
}

// 레터박스 좌표 → 원본 사진 기준 0~1 (여백 밖으로 나간 부분은 자른다)
function unletterbox(boxes, w, h, size) {
  const lb = letterbox(w, h, size);
  const iw = w * lb.scale, ih = h * lb.scale;
  const cut = (v) => Math.max(0, Math.min(1, v));
  return boxes.map((b) => {
    const x = cut((b.x * size - lb.dw) / iw), y = cut((b.y * size - lb.dh) / ih);
    const x2 = cut(((b.x + b.w) * size - lb.dw) / iw), y2 = cut(((b.y + b.h) * size - lb.dh) / ih);
    return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y), score: b.score };
  });
}

// 사진 → 448 레터박스 Float32 (transformers.js 기본 전처리를 쓰면 224로 줄이고 가운데를 잘라 칸이 16×16이 된다)
function detectPixels(bmp, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(124,116,104)';                      // 여백은 ImageNet 평균색 (정규화하면 거의 0)
  g.fillRect(0, 0, size, size);
  const lb = letterbox(bmp.width, bmp.height, size);
  g.drawImage(bmp, lb.dw, lb.dh, bmp.width * lb.scale, bmp.height * lb.scale);
  const px = g.getImageData(0, 0, size, size).data;
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const out = new Float32Array(3 * size * size);
  for (let i = 0, n = size * size; i < n; i++) {
    for (let ch = 0; ch < 3; ch++) out[ch * n + i] = (px[i * 4 + ch] / 255 - mean[ch]) / std[ch];
  }
  return out;
}

// 사진 하나에서 음식 상자들. 못 읽거나 깨졌으면 빈 목록(throw 금지 — 한 장짜리 흐름으로 되돌아간다).
async function detectBoxes(photoId) {
  if (self.FAKE_DETECT) {
    return self.FAKE_DETECT.map((b) => (Array.isArray(b) ? { x: b[0], y: b[1], w: b[2], h: b[3], score: 1 } : b));
  }
  try {
    const head = await loadDetectHead();
    if (!head) return [];
    const blob = await photoTx('readonly', (st) => st.get(photoId));
    if (!blob) return [];
    const bmp = await createImageBitmap(blob);
    const size = DETECT.input;
    const iw = bmp.width, ih = bmp.height;               // close하면 0이 된다 — 미리 적어 둔다
    let hidden;
    try {
      hidden = await (await loadVision()).run?.(detectPixels(bmp, size), size);
    } finally {
      bmp.close?.();
    }
    if (!hidden?.dims) return [];
    const [, n, d] = hidden.dims;                        // (1, 1 + grid², 384) — 맨 앞은 CLS
    const grid = Math.round(Math.sqrt(n - 1));
    if (d !== head.dim || grid * grid !== n - 1) return [];
    const feat = hidden.data.subarray ? hidden.data.subarray(d) : hidden.data.slice(d);
    const found = unletterbox(nmsBoxes(decodeBoxes(feat, head, grid), DETECT.iou), iw, ih, size);
    return found.filter((b) => b.w * b.h <= DETECT.maxArea && b.w > 0 && b.h > 0).slice(0, DETECT.max);
  } catch {
    return [];
  }
}
