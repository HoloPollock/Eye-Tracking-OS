// Sample small eye regions in the worker, using the same unmirrored camera
// frame as the landmark detector. Never store a camera frame for calibration.
const indices = [[33, 133, 468], [362, 263, 473]];
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function locate(face, width, height, [left, right, iris]) {
    const a = face[left], b = face[right], p = face[iris];
    if (!a || !b || !p) return null;
    const x = (a.x + b.x) * width / 2, y = (a.y + b.y) * height / 2;
    const dx = (b.x - a.x) * width, dy = (b.y - a.y) * height;
    const d = Math.hypot(dx, dy);
    if (!(d > 8 && d < width * .3)) return null;
    const u = p.x * width - x, v = p.y * height - y;
    const ix = (u*dx + v*dy) / (d*d), iy = (v*dx - u*dy) / (d*d);
    if (!(Math.abs(ix) < .38 && Math.abs(iy) < .29)) return null;
    return { x, y, dx, dy, d, ix, iy };
}

// Fill small saturated reflections from nearby pixels. When much of the
// region is clipped, use the geometric estimate on its own.
function removeGlare({ pixels, w, h }) {
    let count = 0;
    for (const value of pixels) if (value >= 248) count++;
    if (!count) return pixels;
    if (count > .15 * pixels.length) return null;
    const out = new Uint8ClampedArray(pixels);
    const r = Math.min(8, Math.ceil(.08 * w));
    for (let i = 0; i < pixels.length; i++) {
        if (pixels[i] < 248) continue;
        const x = i % w, y = Math.floor(i / w);
        let sum = 0, n = 0;
        for (let v = Math.max(0, y-r); v <= Math.min(h-1, y+r); v++) {
            for (let u = Math.max(0, x-r); u <= Math.min(w-1, x+r); u++) {
                const value = pixels[v*w + u];
                if (value < 248) { sum += value; n++; }
            }
        }
        if (n) out[i] = sum / n;
    }
    return out;
}

// Align both eyes by their corners, independent of head roll or camera
// resolution. Interpolate a 21 by 11 grid in units of eye width.
function describe(eye, region) {
    const pixels = removeGlare(region);
    if (!pixels) return null;
    const { w, h } = region;
    const grid = [];
    let slope = 0;
    for (let i = -5; i <= 5; i++) {
        for (let j = -10; j <= 10; j++) {
            const x = eye.x - region.x + (j * eye.dx - i * eye.dy) / 20 - .5;
            const y = eye.y - region.y + (j * eye.dy + i * eye.dx) / 20 - .5;
            const u = Math.floor(x), v = Math.floor(y);
            if (u < 0 || u >= w-1 || v < 0 || v >= h-1) return null;
            const k = v*w + u, fx = x-u, fy = y-v;
            const value = (1-fy) * ((1-fx)*pixels[k] + fx*pixels[k+1]) +
                fy * ((1-fx)*pixels[k+w] + fx*pixels[k+w+1]);
            grid.push(value);
            if (Math.abs(i) === 5) slope += j * value;
        }
    }

    // Reduce side-lighting bias using the two outside rows. Normalize
    // contrast before estimating the center of dark pixels near the iris.
    slope /= 1540; // Sum of squared horizontal coordinates on those rows.
    for (let k = 0; k < grid.length; k++) grid[k] -= .65 * slope * (k%21 - 10);
    const mean = grid.reduce((s, a) => s + a, 0) / grid.length;
    const sd = Math.sqrt(grid.reduce((s, a) => s + (a-mean)**2, 0) / grid.length);
    if (!(sd > 4)) return null;
    let mx = 0, my = 0, mass = 0;
    for (let k = 0; k < grid.length; k++) {
        grid[k] = clamp((grid[k] - mean) / sd, -2, 1.25);
        const x = (k%21 - 10) / 20 - eye.ix;
        const y = (Math.floor(k/21) - 5) / 20 - eye.iy;
        const weight = Math.max(0, -grid[k]) * Math.exp(-16*x*x - 28*y*y);
        mx += weight * x;
        my += weight * y;
        mass += weight;
    }
    return mass > 0 ? { grid, x: eye.ix + mx / mass, y: eye.iy + my / mass } : null;
}

export function eyeAppearance(face, width, height, read) {
    if (!face?.length) return null;
    const eyes = [];
    for (const ids of indices) {
        const eye = locate(face, width, height, ids);
        if (!eye) return null;
        const r = Math.ceil(.84 * eye.d);
        const region = read(Math.floor(eye.x-r), Math.floor(eye.y-.7*r), r*2, Math.ceil(1.4*r));
        if (!region) return null;
        const result = describe(eye, region);
        if (!result) return null;
        eyes.push(result);
    }
    const [a, b] = eyes;
    return {
        x: (a.x+b.x) / 2, y: (a.y+b.y) / 2,
        grid: a.grid.map((value, i) => (value + b.grid[i]) / 2)
    };
}

export function createEyeReader() {
    let context;
    try {
        context = new OffscreenCanvas(320, 224).getContext('2d', { willReadFrequently: true });
    } catch {
        return () => null;
    }
    return (frame, face) => {
        if (!context) return null;
        try {
            return eyeAppearance(face, frame.width, frame.height, (x, y, w, h) => {
                if (w > 320 || h > 224 || x < 0 || y < 0 || x+w > frame.width || y+h > frame.height) return null;
                context.drawImage(frame, x, y, w, h, 0, 0, w, h);
                const rgba = context.getImageData(0, 0, w, h).data;
                const pixels = new Uint8Array(w*h);
                for (let i = 0; i < pixels.length; i++) {
                    pixels[i] = Math.round(.299 * rgba[4*i] + .587 * rgba[4*i+1] + .114 * rgba[4*i+2]);
                }
                return { x, y, w, h, pixels };
            });
        } catch {
            // Some browsers support Face Landmarker but not canvas readback.
            context = null;
            return null;
        }
    };
}
