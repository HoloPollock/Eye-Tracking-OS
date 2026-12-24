import { trainTracker } from './gaze-model.js';
import { MAX_GAP } from './gazelistener.js';

// The three test points never enter the fit. Sharing a row and column
// exposes a tracker responding only to diagonal movement.
const quick = [[.5, .5], [.08, .1], [.92, .1], [.92, .9], [.08, .9]];
const extra = [[.08, .5], [.5, .1], [.92, .5], [.5, .9]];
const checks = [[.24, .28], [.76, .28], [.76, .72]];
const settleMs = 550;
const dwellMs = 1150;

function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
}

// Use a window measured in time so a high frame rate doesn't restrict a
// fixation to the last few milliseconds. Reject isolated blinks and jumps.
function settled(frames) {
    const distances = frames.map(() => 0);
    for (const axis of [0, 1, 3, 4]) {
        const center = median(frames.map(r => r.f[axis]));
        const deviations = frames.map(r => Math.abs(r.f[axis] - center));
        const scale = Math.max(.003, median(deviations));
        deviations.forEach((d, i) => { distances[i] = Math.max(distances[i], d / scale); });
    }
    const clean = frames.filter((_, i) => distances[i] < 5);
    if (clean.length < Math.max(3, frames.length * .6)) return [];
    // Bound the size of the image regression system even on fast cameras.
    if (clean.length <= 7) return clean;
    return Array.from({ length: 7 }, (_, i) => clean[Math.round(i * (clean.length - 1) / 6)]);
}

class Fixation {
    constructor(width, height) {
        this.width = width;
        this.height = height;
        this.index = 0;
        this.restartPoint();
    }

    restartPoint() {
        this.frames = [];
        this.start = null;
        this.last = null;
        this.progress = 0;
    }

    update(f, time, eyes) {
        if (this.result) return this.result;
        if (this.last !== null && time - this.last > MAX_GAP) this.restartPoint();
        if (!f || (this.last !== null && time <= this.last)) return;
        this.last = time;
        this.start ??= time;
        const elapsed = time - this.start;
        this.progress = Math.min(1, elapsed / dwellMs);
        if (elapsed < settleMs) return;
        this.frames.push({ f, eyes, time });
        while (this.frames.length > 4 && this.frames[0].time < time - 550) this.frames.shift();
        if (elapsed < dwellMs || this.frames.length < 4) return;
        const frames = settled(this.frames);
        if (!frames.length) return;
        this.result = this.finish(frames);
        this.restartPoint();
        return this.result;
    }

    distance(dx, dy) {
        return Math.hypot(dx * this.width, dy * this.height);
    }
}

export class TrackingCheck extends Fixation {
    constructor(width, height, extended = false) {
        super(width, height);
        this.points = extended ? quick.concat(extra) : quick;
        this.samples = [];
        this.errors = [];
        this.hits = 0;
        this.near = 0;
    }

    get testing() { return this.index >= this.points.length; }
    get count() { return this.points.length + checks.length; }
    get point() {
        return this.testing ? checks[this.index - this.points.length] : this.points[this.index];
    }

    finish(frames) {
        const [x, y] = this.point;
        if (this.testing) {
            const points = frames.map(({ f, eyes }) => this.predict(f, eyes)).filter(Boolean);
            const radius = Math.min(100, .14 * this.width, .19 * this.height);
            const errors = points.map(p => this.distance(p.x - x, p.y - y));
            const near = points.filter((p, i) => errors[i] <= 2 * radius && Math.abs(p.y - y) <= .19 &&
                (p.x - .5) * (x - .5) > 0 && (p.y - .5) * (y - .5) > 0);
            if (near.length > frames.length / 2) this.near++;
            if (errors.filter(e => e <= radius).length > frames.length / 2) this.hits++;
            this.errors.push(median(errors));
        } else {
            this.samples.push(...frames.map(({ f, eyes }) => ({ x, y, f, eyes })));
        }
        this.index++;
        if (this.index === this.points.length) {
            this.predict = trainTracker(this.samples);
            this.samples = [];
            if (!this.predict) return { status: 'no-fit' };
        }
        if (this.index === this.count) {
            const passed = this.hits === checks.length;
            const result = {
                status: passed ? 'passed' : 'missed',
                hits: this.hits,
                error: Math.round(this.errors.reduce((s, e) => s + e, 0) / checks.length)
            };
            if (passed || this.near >= 2) result.predict = this.predict;
            return result;
        }
    }
}

// A short, explicit look at center corrects a common offset without
// learning from whichever button the cursor happened to highlight.
export class Recenter extends Fixation {
    point = [.5, .5];

    constructor(width, height, predict) {
        super(width, height);
        this.predict = predict;
    }

    finish(frames) {
        const points = frames.map(({ f, eyes }) => this.predict(f, eyes)).filter(Boolean);
        if (points.length < 3) return { status: 'unstable' };
        const x = median(points.map(p => p.x)), y = median(points.map(p => p.y));
        const spread = median(points.map(p => this.distance(p.x - x, p.y - y)));
        if (spread > 75 || Math.abs(.5 - x) > .25 || Math.abs(.5 - y) > .25) {
            return { status: 'unstable' };
        }
        return { status: 'centered', dx: .5 - x, dy: .5 - y };
    }
}
