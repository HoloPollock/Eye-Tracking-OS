import test from 'node:test';
import assert from 'node:assert/strict';
import { eyeAppearance } from '../eye-image.js';
import { train, trainTracker } from '../gaze-model.js';
import { sample } from './eyes.mjs';

// A synthetic dark iris in a bright, sloped field. The iris coordinates
// from the landmark detector intentionally stay fixed while the pixels move.
function eyes(x, y, { glare = false, flat = false, scale = 1 } = {}) {
    const face = new Array(478);
    for (const [l, r, i, u] of [[33, 133, 468, .4], [362, 263, 473, .6]]) {
        face[l] = { x: u - .05, y: .5 };
        face[r] = { x: u + .05, y: .5 };
        face[i] = { x: u, y: .5 };
    }
    return eyeAppearance(face, 800 * scale, 450 * scale, (left, top, w, h) => {
        const pixels = new Uint8Array(w*h);
        for (let j = 0; j < h; j++) {
            for (let i = 0; i < w; i++) {
                const dx = (i-w/2)/scale - 23*(.5-x);
                const dy = (j-h/2)/scale - 13*(y-.5);
                const iris = Math.hypot(dx, dy) < 10;
                pixels[j*w+i] = flat ? 80 : glare && Math.hypot(dx, dy) < 2 ? 255 :
                    (iris ? 27 : 170) + 10*i/w;
            }
        }
        return { x: left, y: top, w, h, pixels };
    });
}

test('local eye contrast responds to motion between landmark updates', () => {
    const a = eyes(.1, .1), b = eyes(.9, .9, { glare: true, scale: 2 });
    assert.ok(a.x > b.x && a.y < b.y);
    assert.equal(a.grid.length, 231);
    assert.ok(b.grid.every(Number.isFinite));
    assert.equal(eyes(.5, .5, { flat: true }), null);
    assert.equal(eyeAppearance([], 1280, 720, () => {}), null);
});

test('pixels reduce error when landmarks lag and missing images fall back to the same fit', () => {
    const rows = [[.5,.5],[.08,.1],[.92,.1],[.92,.9],[.08,.9]].map(([x, y]) =>
        ({ x, y, f: sample(x, y), eyes: eyes(x, y) }));
    const predict = trainTracker(rows);
    const geometry = train(rows);
    const f = sample(.5,.5);
    const right = predict(f, eyes(.8, .5));
    assert.ok(right.x > geometry(f).x + .04);
    assert.ok(right.x - geometry(f).x <= .105);
    assert.deepEqual(predict(f, null), geometry(f));
    assert.deepEqual(predict(f, { grid: [] }), geometry(f));
    assert.equal(predict(null, eyes(.5,.5)), null);
});
