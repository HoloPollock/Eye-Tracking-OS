import test from 'node:test';
import assert from 'node:assert/strict';
import { TrackingCheck } from '../tracking-check.js';
import { sample } from './eyes.mjs';

const eyes = ([x, y]) => sample(x, y);

function run(check, look = c => c.point) {
    const seen = new Set();
    for (let t=0; t<30000; t+=50) {
        if (check.testing) assert.ok(!seen.has(String(check.point)));
        else seen.add(String(check.point));
        const result = check.update(eyes(look(check)), t);
        if (result) return result;
    }
    throw Error('Check did not finish');
}

test('both paths learn a mapping then check unseen points', () => {
    for (const extended of [false, true]) {
        const check = new TrackingCheck(1440, 900, extended);
        const result = run(check);
        assert.equal(result.status, 'passed');
        assert.equal(check.hits, 3);
        const p = result.predict(eyes([.72, .39]));
        assert.ok(Math.hypot(p.x-.72,p.y-.39)<.01);
    }
});

test('a face alone and a centered prediction cannot pass', () => {
    const start = () => new TrackingCheck(1440,900);
    assert.equal(run(start(), () => [.5,.5]).status, 'no-fit');
    assert.deepEqual(run(start(), c => c.testing ? [.5,.5] : c.point), {status:'missed',hits:0});
    assert.deepEqual(run(start(), c => c.testing ? [c.point[0],.5] : c.point), {status:'missed',hits:0});
    assert.deepEqual(run(start(), c => c.testing && c.hits ? [.5,.5] : c.point), {status:'missed',hits:1});
});

test('two hits allow a manual trial but never a pass', () => {
    const partial = run(new TrackingCheck(1440, 900), c => c.hits === 2 ? [.5, .5] : c.point);
    assert.equal(partial.status, 'missed');
    assert.equal(partial.hits, 2);
    assert.equal(typeof partial.predict, 'function');
});

test('diagonal-only movement after the fit cannot pass', () => {
    const result = run(new TrackingCheck(1440, 900), c => c.testing ? [c.point[0], c.point[0]] : c.point);
    assert.equal(result.status, 'missed');
});

test('lost or repeated frames cannot advance the target', () => {
    const check = new TrackingCheck(1440,900);
    for (let t=0;t<950;t+=50) check.update(eyes(check.point), t);
    assert.ok(check.frames.length);
    check.update(null, 1500);
    assert.equal(check.frames.length, 0);
    for (let i=0;i<100;i++) check.update(eyes(check.point), 2000);
    assert.equal(check.index, 0);
    for (let t=2050;t<3200;t+=50) check.update(eyes(check.point), t);
    assert.equal(check.index, 1);
    check.update(null, 4000);
    assert.equal(check.index, 1);
});
