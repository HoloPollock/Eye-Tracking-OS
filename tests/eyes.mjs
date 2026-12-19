import { features } from '../gaze-model.js';

// Non-square camera, different offsets and gains per eye. Angles are in radians.
export function sample(x, y, { roll = 0, size = 44, shut = 0, offset = 0 } = {}) {
    const points = new Array(478);
    const c = Math.cos(roll), s = Math.sin(roll);
    const pos = (base, dy, z = 0) => ({
        x: .5 + (base * c - dy * s) * size / 1280,
        y: .5 + (base * s + dy * c) * size / 720,
        z: z * size / 1280
    });
    points[10] = pos(0, -2);
    points[152] = pos(0, 3);
    points[1] = pos(0, 1, -.5);
    function eye([l, r, t, b, iris], base, gap, u, v) {
        points[l] = pos(base - .5, 0);
        points[r] = pos(base + .5, 0);
        points[t] = pos(base, -gap / 2);
        points[b] = pos(base, gap / 2);
        points[iris] = pos(base + u, v);
    }
    x -= .5;
    y -= .5;
    eye([33, 133, 159, 145, 468], -1, shut ? 0 : .23, .02 - .31*x + .04*y + offset, .19*y - .03*x);
    eye([362, 263, 386, 374, 473], 1, shut === 2 ? 0 : .21, -.27*x + .03*y, .01 + .23*y + .02*x);
    return features(points, 1280, 720);
}
