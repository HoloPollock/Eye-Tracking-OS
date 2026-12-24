// Express both eyes in a common coordinate system. Rotate with the line
// between the outer corners and measure each iris in units of eye width.
export function features(lm, width, height) {
    if (!lm || lm.length < 478 || !(width > 0 && height > 0)) return null;
    const a = lm[33], b = lm[263];
    if (!a || !b) return null;
    const ratio = height / width;
    const dx = b.x - a.x, dy = (b.y - a.y) * ratio;
    const span = Math.hypot(dx, dy), roll = Math.atan2(dy, dx);
    if (!(span > .025 && span < .95) || Math.abs(roll) > 1) return null;
    const c = dx / span, s = dy / span;
    const ox = (b.x + a.x) / 2, oy = (a.y + b.y) / 2;
    function local(i) {
        const u = lm[i]?.x - ox, v = (lm[i]?.y - oy) * ratio;
        return [(c*u + s*v) / span, (c*v - s*u) / span];
    }
    function eye(left, right, iris, top, bottom) {
        const [x, y] = local(left), [u, v] = local(right), [i, j] = local(iris);
        const [tx, ty] = local(top), [bx, by] = local(bottom);
        const w = u - x;
        if (!(w > .10 && w < .50)) return null;
        return [
            (2*i - x - u) / (2*w), (2*j - y - v) / (2*w),
            (tx + bx - x - u) / (2*w), (ty + by - y - v) / (2*w), (by - ty) / w
        ];
    }
    const l = eye(33, 133, 468, 159, 145), r = eye(362, 263, 473, 386, 374);
    if (!l || !r || Math.max(l[4], r[4]) < .06) return null;
    const eyes = l.map((v, i) => (v + r[i]) / 2);
    const yaw = Math.atan2(b.z - a.z, span);
    const pitch = Math.atan2((lm[152]?.z - lm[10]?.z) / span, local(152)[1] - local(10)[1]);
    const tx = ox - .5, ty = (oy - .5) * ratio;
    const out = [
        ...eyes, yaw, pitch, ...local(1), c*tx + s*ty, c*ty - s*tx,
        Math.log(span), roll, l[0] - r[0], l[1] - r[1]
    ];
    return out.every(Number.isFinite) && Math.abs(eyes[0]) < .6 && Math.abs(eyes[1]) < .45 ? out : null;
}

// Correct part of the horizontal displacement caused by head rotation.
// Fit the remaining sensitivity separately for each person.
function adjust(f) {
    return [f[0] + .19 * f[5], ...f.slice(1)];
}

const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const average = a => a.reduce((sum, v) => sum + v, 0) / a.length;
const center = a => a[0].map((_, i) => average(a.map(v => v[i])));
const valid = f => Array.isArray(f) && f.length === 15 && f.every(Number.isFinite);

// Solve the normal equations with ridge regularization. The positive
// diagonal penalty keeps the system invertible even with very few samples.
function solve(X, y, penalty) {
    const cols = X[0].map((_, j) => X.map(x => x[j]));
    const K = cols.map((a, i) => cols.map((b, j) => dot(a, b) + (i === j ? penalty : 0)));
    return eliminate(K, cols.map(col => dot(col, y)));
}

function eliminate(K, w) {
    const n = w.length;
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const m = K[j][i] / K[i][i];
            for (let k = i; k < n; k++) K[j][k] -= m * K[i][k];
            w[j] -= m * w[i];
        }
    }
    for (let i = n - 1; i >= 0; i--) {
        for (let j = i + 1; j < n; j++) w[i] -= K[i][j] * w[j];
        w[i] /= K[i][i];
    }
    return w;
}

function fit(rows, axis, scales, lambda, poly) {
    const target = average(rows.map(r => r[axis]));
    const mu = center(rows.map(r => r.f));
    function design(f) {
        const d = f.map((x, i) => x - mu[i]);
        // Limit extrapolation when the head shifts relative to the camera.
        d[9] = .025 * Math.tanh(d[9] / .025);
        d[10] = .013 * Math.tanh(d[10] / .013);
        const terms = d.map((v, i) => v * scales[i]);
        if (poly) {
            const x = Math.max(-1.6, Math.min(1.6, d[0] * 10));
            const y = Math.max(-1.6, Math.min(1.6, (d[1] + d[3]) * 14));
            terms.push(x*x * poly[0], x*y * poly[1], y*y * poly[2]);
        }
        return terms;
    }
    const raw = rows.map(r => design(r.f)), offset = center(raw);
    const X = raw.map(r => r.map((x, i) => x - offset[i]));
    const y = rows.map(r => r[axis] - target);
    const w = solve(X, y, lambda * rows.length);
    const b = target - dot(offset, w);
    return f => b + dot(design(f), w);
}

// Axis-specific scales control how much the fit relies on each measurement.
// Iris x/y, lid x/y and aperture, yaw/pitch, nose x/y, face center x/y,
// log size, roll and horizontal/vertical disagreement between eyes.
const XS = [5, .9, 1, 1, .7, .5, .3, 1, .3, .5, .3, .1, 1, .8, .6];
const YS = [.75, 15, 1, 18, 5, .3, 1, .3, 2, .8, 13, .2, 1.5, 7, .5];

// The longer retry supplies enough redundancy to spot one grossly
// mislabeled fixation. Avoid fitting a curve through that missing corner.
function outlier(means) {
    if (means.length < 8) return null;
    const x = fit(means, 'x', XS, .001);
    const y = fit(means, 'y', YS, .0035);
    const errors = means.map(p => ({ p, error: Math.hypot(x(p.f) - p.x, y(p.f) - p.y) }));
    errors.sort((a, b) => b.error - a.error);
    return errors[0].error > Math.max(.55, 2 * errors[1].error) ? errors[0].p : null;
}

export function train(samples) {
    if (!Array.isArray(samples)) return null;
    const rows = samples.filter(r => valid(r?.f) && Number.isFinite(r.x + r.y))
        .map(({ x, y, f }) => ({ x, y, f: adjust(f) }));
    if (rows.length < 5) return null;
    const target = center(rows.map(r => [r.x, r.y]));
    const u = rows.map(r => r.x - target[0]), v = rows.map(r => r.y - target[1]);
    if (dot(u, u) * dot(v, v) - dot(u, v)**2 < 1e-6 * rows.length**2) return null;
    const mu = center(rows.map(r => r.f));
    if (!rows.some(({ f }) => Math.abs(f[0] - mu[0]) > .004) ||
        !rows.some(({ f }) => Math.abs(f[1] - mu[1]) + Math.abs(f[3] - mu[3]) > .002)) return null;

    // Give the settled mean at each fixation two extra votes to reduce
    // the influence of frame-level noise.
    const groups = new Map();
    for (const row of rows) {
        const key = row.x + ',' + row.y;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    const means = Array.from(groups.values(), a => ({
        x: a[0].x, y: a[0].y, f: center(a.map(r => r.f))
    }));
    const bad = outlier(means);
    const pooled = rows.concat(means, means).filter(r => !bad || r.x !== bad.x || r.y !== bad.y);
    const xx = fit(pooled, 'x', XS, .001, !bad && [.25, .3, .01]);
    const yy = fit(pooled, 'y', YS, .0035, !bad && [.07, .1, .16]);
    return f => {
        if (!valid(f)) return null;
        const z = adjust(f);
        // A single wildly displaced iris can cross the whole screen. Use
        // the nearer eye and the person's usual disparity in that case.
        for (const axis of [0, 1]) {
            const difference = z[13 + axis] - mu[13 + axis];
            if (Math.abs(difference) > .22) {
                z[axis] -= Math.sign(z[axis] - mu[axis]) * Math.abs(difference) / 2;
                z[13 + axis] = mu[13 + axis];
            }
        }
        const x = xx(z), y = yy(z);
        return Number.isFinite(x + y) ? { x, y } : null;
    };
}

// Learn the relation between local eye contrast and gaze on this camera.
// The extra measurements react to iris motion in the current frame, even
// when the landmark detector is still smoothing a fast change of gaze.
function imageVector(f, eyes) {
    if (!eyes || eyes.grid?.length !== 231) return null;
    const values = [
        2 * (f[0] + .19 * f[5]), 2 * f[1], f[3], .5 * f[4],
        2 * eyes.x, 2 * eyes.y, ...eyes.grid.map(v => v * .35 / Math.sqrt(231))
    ];
    return values.every(Number.isFinite) ? values : null;
}

function fitImages(samples) {
    const rows = samples.map(({ x, y, f, eyes }) => ({ x, y, v: f && imageVector(f, eyes) }))
        .filter(r => r.v);
    if (rows.length < 5 || rows.length < .8 * samples.length) return null;
    const mu = center(rows.map(r => r.v));
    const centered = v => v.map((a, i) => a - mu[i]);
    // There are many more pixel measurements than calibration frames.
    // Solve the smaller system in sample space, then retain only coefficients.
    const z = rows.map(r => centered(r.v));
    const gram = z.map((a, i) => z.map((b, j) => dot(a, b) + (i === j ? .0005 : 0)));
    function axis(key) {
        const bias = average(rows.map(r => r[key]));
        const weights = eliminate(gram.map(r => r.slice()), rows.map(r => r[key] - bias));
        const coefficients = mu.map((_, i) => dot(weights, z.map(v => v[i])));
        return v => bias + dot(coefficients, v);
    }
    const x = axis('x'), y = axis('y');
    return (f, eyes) => {
        const input = imageVector(f, eyes);
        if (!input) return null;
        const v = centered(input);
        return { x: x(v), y: y(v) };
    };
}

export function trainTracker(samples) {
    const geometry = train(samples);
    if (!geometry) return null;
    const appearance = fitImages(samples);
    if (!appearance) return geometry;
    return (f, eyes) => {
        const a = geometry(f);
        if (!a) return null;
        const b = appearance(f, eyes);
        if (!b) return a;
        // Limit the effect of lighting changes or a shifted camera crop.
        const blend = key => a[key] + .65 * Math.max(-.16, Math.min(.16, b[key] - a[key]));
        return { x: blend('x'), y: blend('y') };
    };
}
