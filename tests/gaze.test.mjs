import test from 'node:test';
import assert from 'node:assert/strict';
import { features, train } from '../gaze-model.js';
import { GazeFilter, MAX_GAP, pickTarget } from '../gazelistener.js';
import { sample } from './eyes.mjs';

function calibration() {
    const rows = [];
    for (const y of [.08, .5, .92]) for (const x of [.08, .5, .92]) {
        for (let i = 0; i < 7; ++i) rows.push({ x, y, f: sample(x, y) });
    }
    return rows;
}

test('calibrates across head roll, scale and one closed eye', () => {
    const predict = train(calibration());
    for (const shut of [0, 1]) {
        const p = predict(sample(.27, .78, { roll: .2, size: 60, shut }));
        assert.ok(Math.hypot(p.x - .27, p.y - .78) < .01);
    }
    assert.equal(predict(sample(.3, .4, { shut: 2 })), null);
    assert.equal(features([], 640, 480), null);
});

test('off-grid results are continuous and independent of calibration order', () => {
    const data = calibration();
    const forward = train(data), reverse = train(data.reverse());
    let previous = -Infinity;
    for (let i = 0; i <= 100; i++) {
        const f = sample(i / 100, .37);
        const point = forward(f), reversed = reverse(f);
        assert.ok(point.x > previous);
        assert.ok(Math.hypot(point.x - reversed.x, point.y - reversed.y) < 1e-10);
        previous = point.x;
    }
    assert.equal(forward(null), null);
    assert.equal(forward([NaN]), null);
});

test('rejects insufficient, stationary and collinear calibration', () => {
    assert.equal(train([]), null);
    assert.equal(train(calibration().map(p => ({ ...p, f: sample(.5, .5) }))), null);
    assert.equal(train(calibration().filter(p => p.y === .5)), null);
});

test('reduces the effect of a bad calibration dot and an errant eye', () => {
    const samples = calibration();
    for (const row of samples.slice(0, 7)) row.f = sample(.88, .86);
    const predict = train(samples);
    const result = predict(sample(.08, .08));
    assert.ok(Math.hypot(result.x - .08, result.y - .08) < .02);
    assert.ok(Math.abs(predict(sample(.3, .2, { offset: .3 })).x - .3) < .03);
});

test('rejects single spikes, follows sustained movement and resets after a gap', () => {
    const filter = new GazeFilter();
    const at = (x, time) => filter.update({ x, y: 100 }, time).x;
    at(100, 0);
    at(100, 33);
    assert.equal(at(900, 66), 100);
    assert.equal(at(100, 99), 100);
    at(100, 132);
    at(900, 165);
    at(900, 198);
    assert.ok(at(900, 231) > 800);
    assert.equal(filter.update({ x: NaN, y: 40 }, 264), null);
    assert.equal(at(0, 231 + MAX_GAP + 1), 0);
    assert.equal(filter.history.length, 1);
});

test('picks a single nearby target, resists boundary jitter and preserves video edges', () => {
    const rect = (left, right, id) => ({
        id, querySelector: () => null,
        getBoundingClientRect: () => ({ left, right, width: right - left, height: 100, top: 0, bottom: 100 })
    });
    const a = rect(0, 45), b = rect(85, 185), player = rect(50, 800, 'player');
    const pick = (x, targets, active) => pickTarget({ x, y: 20, rx: 50, ry: 50 }, targets, active);
    assert.equal(pick(69, [a, b]), b);
    assert.equal(pick(69, [a, b], a), a);
    assert.equal(pick(90, [a, b], a), b);
    assert.equal(pick(70, [player, a]), a);
    assert.equal(pick(300, [a, b]), null);
    assert.equal(pick(300, [a, player]), player);
});

test('the filter follows a sustained shift quickly at 30 fps', () => {
    for (const [step, frames] of [[100, 5], [250, 2]]) {
        const filter = new GazeFilter();
        for (let i = 0; i < 15; i++) filter.update({ x: 100, y: 110 }, i * 1000 / 30);
        for (let i = 15; i < 15 + frames; i++) {
            filter.update({ x: 100 + step, y: 110 }, i * 1000 / 30);
        }
        assert.ok(filter.point.x >= 100 + .9 * step);
        assert.equal(filter.point.y, 110);
    }
});
