// Coordinates are viewport pixels. Age out old fixations even if inference
// stops entirely. A blink can interrupt highlighting, but never confirm it.
export const MAX_GAP = 250;

function median(values) {
    return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

export class GazeFilter {
    history = [];
    point = null;
    time = -Infinity;

    update(point, time) {
        if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null;
        if (!this.point || time - this.time > MAX_GAP) {
            this.history = [];
            this.point = point;
        }
        const dt = time - this.time;
        this.time = time;
        this.history.push(point);
        if (this.history.length > 3) this.history.shift();
        if (this.history.length < 2) return this.point;

        // Two consecutive measurements must agree on a move. A single
        // spike, even at the edge of the screen, never starts a jump.
        const prev = this.history.at(-2);
        const separation = Math.hypot(point.x - prev.x, point.y - prev.y);
        const mx = (point.x + prev.x) / 2 - this.point.x;
        const my = (point.y + prev.y) / 2 - this.point.y;
        const move = Math.hypot(mx, my);
        const coherent = move > 105 && separation < move * .6;
        if (!coherent && this.history.length < 3) return this.point;

        // Follow a settled change immediately. Near a fixation, suppress
        // measurement noise and use a time constant independent of frame rate.
        const dx = coherent ? mx : median(this.history.map(p => p.x)) - this.point.x;
        const dy = coherent ? my : median(this.history.map(p => p.y)) - this.point.y;
        const distance = Math.hypot(dx, dy);
        // Smaller shifts need a third sample. Speed up only when the full
        // window lies ahead of the cursor in the direction of the shift.
        const sustained = separation < distance && distance > 12 && this.history.length === 3 && this.history.every(p =>
            (p.x - this.point.x) * dx + (p.y - this.point.y) * dy > .4 * distance ** 2);
        const tau = coherent ? 14 : sustained ? 40 : 35 + 230 / (1 + (distance / 135) ** 2);
        const alpha = 1 - Math.exp(-dt / tau);
        this.point = { x: this.point.x + alpha * dx, y: this.point.y + alpha * dy };
        return this.point;
    }
}

// Match the demo's translucent ellipse. Bound its growth during a long jump
// so one stray measurement can't put the entire page within reach.
function radius(history, key) {
    const mean = history.reduce((sum, p) => sum + p[key], 0) / history.length;
    const variance = history.reduce((sum, p) => sum + (p[key] - mean) ** 2, 0) / history.length;
    return Math.min(80, Math.max(50, 5 * Math.sqrt(Math.sqrt(variance))));
}

export function pickTarget({ x, y, rx, ry }, targets, active) {
    let best = null;
    let score = Infinity;
    for (const target of targets) {
        // An expanded film's description can cover the next poster. Aim at
        // the poster itself, then let the reader linger over its description.
        const rect = (target.querySelector('img') || target).getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const dx = Math.max(0, rect.left - x, x - rect.right);
        const dy = Math.max(0, rect.top - y, y - rect.bottom);
        const distance = Math.hypot(dx / rx, dy / ry);
        if (distance > 1) continue;

        // Prefer the nearest intersecting control. Reserve the large video
        // play/pause surface for when no edge control is within reach.
        const priority = target.id === 'player' ? 2 : 0;
        const cost = priority + distance - (target === active ? 0.18 : 0);
        if (cost < score) {
            best = target;
            score = cost;
        }
    }
    if (!best && active?.matches('.film')) {
        const text = active.querySelector('.text').getBoundingClientRect();
        if (x >= text.left && x <= text.right && y >= text.top && y <= text.bottom) return active;
    }
    return best;
}

export class GazeSelection {
    constructor(content, cursor) {
        this.content = content;
        this.cursor = cursor;
        this.reset();
    }

    reset() {
        clearTimeout(this.timeout);
        this.filter = new GazeFilter();
        this.cursor.hidden = true;
        this.candidate = null;
        this.focus(null);
        document.documentElement.classList.remove('gaze');
    }

    focus(target) {
        this.active?.classList.remove('hover');
        this.active = target;
        target?.classList.add('hover');
    }

    update(prediction, time) {
        if (this.content.classList.length) {
            if (!this.cursor.hidden) this.reset();
            return;
        }
        if (this.filter.point && time - this.filter.time > MAX_GAP) this.reset();
        if (!prediction) {
            this.candidate = null;
            return;
        }

        const point = this.filter.update(prediction, time);
        if (!point) return;
        clearTimeout(this.timeout);
        this.timeout = setTimeout(() => this.reset(), MAX_GAP);
        const rx = radius(this.filter.history, 'x');
        const ry = radius(this.filter.history, 'y');
        const targets = this.content.querySelectorAll('[onclick]');
        const target = pickTarget({ ...point, rx, ry }, targets, this.active);
        if (this.cursor.hidden) document.documentElement.classList.add('gaze');
        this.cursor.hidden = false;
        this.cursor.style.width = 2 * rx + 'px';
        this.cursor.style.height = 2 * ry + 'px';
        this.cursor.style.transform = `translate(${point.x - rx}px, ${point.y - ry}px)`;

        if (target !== this.candidate) {
            this.candidate = target;
            this.since = time;
        }
        if (target !== this.active && time - this.since >= 100) this.focus(target);
    }

    confirm() {
        if (this.active && this.active === this.candidate &&
            this.content.contains(this.active) && !this.content.classList.length &&
            performance.now() - this.filter.time <= MAX_GAP) {
            this.active.click();
            if (this.content.classList.length) this.reset();
        }
    }
}
