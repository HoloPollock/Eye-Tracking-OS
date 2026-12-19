// Express the iris in units of eye width, on axes fixed to the eye corners.
// Unlike the eyelid gap, the denominator stays stable when looking down.
export function features(landmarks, width, height) {
  function eye(a, b, top, bottom, iris) {
    const [l, r, t, d, p] = [a, b, top, bottom, iris].map(i => landmarks?.[i]);
    if (!l || !r || !t || !d || !p) return [0, 0, 0];
    const dx = (r.x - l.x) * width, dy = (r.y - l.y) * height;
    const scale = dx * dx + dy * dy;
    const x = (p.x - l.x) * width, y = (p.y - l.y) * height;
    const u = (x * dx + y * dy) / scale - 0.5;
    const v = (y * dx - x * dy) / scale;
    const gap = Math.abs((d.y - t.y) * height * dx - (d.x - t.x) * width * dy) / scale;
    if (!(Math.abs(u) < 0.48 && Math.abs(v) < 0.36 && gap > 0.095 && gap < 0.8)) {
      return [0, 0, 0];
    }
    return [u, v, Math.min(1, (gap - 0.095) / 0.09)];
  }
  const a = eye(33, 133, 159, 145, 468), b = eye(362, 263, 386, 374, 473);
  return a[2] || b[2] ? a.concat(b) : null;
}

function median(values) {
  values.sort((a, b) => a - b);
  const i = values.length >> 1;
  return (values[i] + values[values.length - 1 - i]) / 2;
}

// Fit screen -> iris, then invert. Calibration labels are exact while
// measured positions are noisy, so this avoids biasing gaze toward center.
function fit(dots) {
  let x = 0, y = 0, u = 0, v = 0, weight = 0;
  for (const p of dots) {
    x += p.x * p.w; y += p.y * p.w;
    u += p.u * p.w; v += p.v * p.w;
    weight += p.w;
  }
  x /= weight; y /= weight; u /= weight; v /= weight;
  let xx = 0, xy = 0, yy = 0, xu = 0, xv = 0, yu = 0, yv = 0;
  for (const p of dots) {
    const a = (p.x - x) * p.w, b = (p.y - y) * p.w;
    xx += a * (p.x - x); xy += a * (p.y - y); yy += b * (p.y - y);
    xu += a * (p.u - u); xv += a * (p.v - v);
    yu += b * (p.u - u); yv += b * (p.v - v);
  }
  // The inverse least-squares transform is covariance(screen) times
  // inverse(cross-covariance). Reject collinear dots or a stationary iris.
  const area = xx * yy - xy * xy;
  const det = xu * yv - xv * yu;
  if (!(area > 1e-6 && Math.abs(det) > 0.0002 * area)) return null;
  return (a, b) => ({
    x: x + ((xx * yv - xy * xv) * (a - u) + (xy * xu - xx * yu) * (b - v)) / det,
    y: y + ((xy * yv - yy * xv) * (a - u) + (yy * xu - xy * yu) * (b - v)) / det
  });
}

function trainEye(groups, i) {
  const dots = [];
  for (const {x, y, frames} of groups.values()) {
    const valid = frames.filter(f => f[i + 2] > 0);
    if (valid.length) {
      const center = j => median(valid.map(f => f[i + j]));
      dots.push({x, y, u: center(0), v: center(1), confidence: center(2), w: 1, valid});
    }
  }
  if (dots.length < 4) return null;
  let predict = fit(dots);
  if (!predict) return null;
  // Downweight dots collected before the user's eyes settled.
  for (let pass = 0; pass < 3; ++pass) {
    for (const p of dots) {
      const g = predict(p.u, p.v);
      p.w = p.confidence / (1 + (Math.hypot(g.x - p.x, g.y - p.y) / 0.12) ** 2);
    }
    predict = fit(dots);
    if (!predict) return null;
  }
  // Per-axis precision includes both model error and noise within a fixation.
  const errors = dots.flatMap(p => p.valid.map(f => {
    const g = predict(f[i], f[i + 1]);
    return {x: Math.abs(g.x - p.x), y: Math.abs(g.y - p.y)};
  }));
  const sx = median(errors.map(e => e.x)), sy = median(errors.map(e => e.y));
  return f => {
    if (!f[i + 2]) return null;
    const {x, y} = predict(f[i], f[i + 1]);
    // Defer to the other eye when this eye points well beyond the screen.
    const outside = Math.max(0, -x, x - 1, -y, y - 1);
    const q = f[i + 2] / (1 + (outside / 0.1) ** 2);
    return {x, y, wx: q / (0.001 + sx * sx), wy: q / (0.001 + sy * sy)};
  };
}

export function train(samples) {
  const groups = new Map();
  for (const {x, y, f} of samples) {
    if (!f) continue;
    const key = x + ',' + y;
    if (!groups.has(key)) groups.set(key, {x, y, frames: []});
    groups.get(key).frames.push(f);
  }
  const eyes = [trainEye(groups, 0), trainEye(groups, 3)].filter(Boolean);
  if (!eyes.length) return null;
  return f => {
    if (!f) return null;
    const [a, b] = eyes.map(eye => eye(f)).filter(Boolean);
    if (!a) return null;
    if (!b) return {x: a.x, y: a.y};
    return {
      x: (a.x * a.wx + b.x * b.wx) / (a.wx + b.wx),
      y: (a.y * a.wy + b.y * b.wy) / (a.wy + b.wy)
    };
  };
}
