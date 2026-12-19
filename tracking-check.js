import { train } from './gaze-model.js';
import { MAX_GAP } from './gazelistener.js';

// First learn the user's range. Test three positions that never enter the fit.
// Sharing a row and a column exposes a tracker responding on only one axis.
const quick = [[.5, .5], [.08, .1], [.92, .1], [.92, .9], [.08, .9]];
const extra = [[.08, .5], [.5, .1], [.92, .5], [.5, .9]];
const checks = [[.24, .28], [.76, .28], [.76, .72]];
const settleMs = 550;
const dwellMs = 1150;

export class TrackingCheck {
    constructor(width, height, extended = false) {
        this.width = width;
        this.height = height;
        this.points = extended ? quick.concat(extra) : quick;
        this.index = 0;
        this.samples = [];
        this.hits = 0;
        this.restartPoint();
    }

    get testing() { return this.index >= this.points.length; }
    get count() { return this.points.length + checks.length; }
    get point() {
        return this.testing ? checks[this.index - this.points.length] : this.points[this.index];
    }

    restartPoint() {
        this.frames = [];
        this.start = null;
        this.last = null;
        this.progress = 0;
    }

    // Advance only on fresh, centered frames. A blink never labels a missing
    // frame, and losing the face for longer restarts just the current target.
    update(f, time) {
        if (this.result) return this.result;
        if (this.last !== null && time - this.last > MAX_GAP) this.restartPoint();
        if (!f || (this.last !== null && time <= this.last)) return;
        this.last = time;
        this.start ??= time;
        const elapsed = time - this.start;
        this.progress = Math.min(1, elapsed / dwellMs);
        if (elapsed < settleMs) return;
        this.frames.push(f);
        if (this.frames.length > 7) this.frames.shift();
        if (elapsed < dwellMs || this.frames.length < 4) return;

        const [x, y] = this.point;
        if (this.testing) {
            // A centered or stationary cursor must not pass. Require a majority
            // of the recent predictions in the correct quadrant and near the dot.
            const radius = Math.min(.15 * Math.hypot(this.width, this.height), .20 * this.width);
            const hits = this.frames.filter(frame => {
                const p = this.predict(frame);
                return p && Math.abs(p.y - y) <= .19 &&
                    (p.x - .5) * (x - .5) > 0 && (p.y - .5) * (y - .5) > 0 &&
                    Math.hypot((p.x - x) * this.width, (p.y - y) * this.height) <= radius;
            });
            if (hits.length > this.frames.length / 2) this.hits++;
        } else {
            this.samples.push(...this.frames.map(f => ({ x, y, f })));
        }
        this.index++;
        this.restartPoint();
        if (this.index === this.points.length) {
            this.predict = train(this.samples);
            this.samples = [];
            if (!this.predict) this.result = { status: 'no-fit' };
        }
        if (this.index === this.count) {
            this.result = this.hits === checks.length
                ? { status: 'passed', predict: this.predict }
                : { status: 'missed', hits: this.hits };
            if (this.hits === 2) this.result.predict = this.predict;
        }
        return this.result;
    }
}
