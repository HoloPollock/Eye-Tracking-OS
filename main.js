import { features, train } from './gaze-model.js';
import { GazeSelection, MAX_GAP } from './gazelistener.js';

const grid = document.getElementById('calibrator');
const video = document.createElement('video');
video.id = 'camera';
video.muted = true;
video.playsInline = true;
const box = document.createElement('div');
box.id = 'face-box';
grid.append(video, box);

const cursor = document.createElement('div');
cursor.id = 'eyeCursor';
document.body.append(cursor);
const selection = new GazeSelection(document.getElementById('content'), cursor);

let worker = null;
let predict = null;
let recent = [];
const dots = new Map();
const buttons = grid.querySelectorAll('.cali-bttn');

function markDot(dot, state) {
    dot.classList.toggle('accepted', state === 'accepted');
    dot.classList.toggle('retry', state === 'retry');
    dot.title = state === 'accepted' ? 'Saved. Press C when all dots are green.'
        : 'Wait for the green square, look at this dot, then click it.';
}

function reset() {
    recent = [];
    selection.reset();
}

function stop(error) {
    worker?.terminate();
    worker = null;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    predict = null;
    dots.clear();
    grid.classList.remove('show');
    reset();
    if (error) console.warn('Eye tracking unavailable. Mouse controls are still enabled.', error);
}

function calibrate() {
    reset();
    dots.clear();
    for (const dot of buttons) markDot(dot, null);
    box.style.borderColor = 'red';
    grid.classList.add('show');
}

// Use a short window ending at the click, before the user looks at the next
// dot. Clicking a dot again replaces its samples. Only dot clicks train gaze.
grid.addEventListener('click', event => {
    if (!grid.classList.contains('show') || !event.target.matches('.cali-bttn')) return;
    const samples = recent.filter(p => performance.now() - p.time < MAX_GAP);
    if (!samples.length) {
        // A blink on a second click must not discard a good sample.
        if (!dots.has(event.target)) markDot(event.target, 'retry');
        return;
    }
    const rect = event.target.getBoundingClientRect();
    const x = (rect.left + rect.width / 2) / innerWidth;
    const y = (rect.top + rect.height / 2) / innerHeight;
    dots.set(event.target, samples.map(({ f }) => ({ f, x, y })));
    markDot(event.target, 'accepted');
    recent = [];
});

function finishCalibration() {
    // A second C with no clicks cancels recalibration if a previous fit exists.
    const model = train([...dots.values()].flat());
    if (!model && (!predict || dots.size)) {
        // Keep the camera open and retain partial progress. A complete grid
        // with no usable fit (e.g. stationary eyes) needs a fresh pass.
        if (dots.size === buttons.length) dots.clear();
        for (const dot of buttons) {
            if (!dots.has(dot)) markDot(dot, 'retry');
        }
        recent = [];
        return;
    }
    predict = model || predict;
    dots.clear();
    grid.classList.remove('show');
    reset();
}

function onFrame({ face, time }) {
    if (document.hidden || performance.now() - time > MAX_GAP) return;
    const f = features(face, video.videoWidth, video.videoHeight);
    if (grid.classList.contains('show')) {
        // The preview letterboxes non-4:3 cameras. Compare in preview pixels.
        const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
        const centered = f && [face[468], face[473]].every(p => p &&
            Math.abs(p.x - 0.5) * video.videoWidth * scale < box.clientWidth / 2 &&
            Math.abs(p.y - 0.5) * video.videoHeight * scale < box.clientHeight / 2);
        box.style.borderColor = centered ? 'green' : 'red';
        if (!centered) {
            recent = [];
            return;
        }
        recent.push({ f, time });
        if (recent.length > 7) recent.shift();
        return;
    }

    const point = predict?.(f);
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
        selection.update(null, time);
        return;
    }
    const clamp = n => Math.min(1, Math.max(0, n));
    selection.update({ x: clamp(point.x) * innerWidth, y: clamp(point.y) * innerHeight }, time);
}

async function start() {
    let session;
    try {
        session = new Worker(new URL('./tracker-worker.js', import.meta.url), { type: 'module' });
        worker = session;
        // The worker's module loads asynchronously. Sending before its ready
        // message can lose the first frame and stall the entire session.
        let busy = true;
        let previousTime = -1;
        session.onmessage = ({ data }) => {
            if (worker !== session) return;
            busy = false;
            if (!data.ready) onFrame(data);
        };
        session.onerror = error => {
            if (worker === session) stop(error);
        };
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
        });
        if (worker !== session) {
            stream.getTracks().forEach(track => track.stop());
            return;
        }
        stream.getVideoTracks()[0].onended = () => {
            if (worker === session) stop();
        };
        video.srcObject = stream;
        await video.play();
        if (worker !== session) return;
        calibrate();

        // Wait for a fresh camera frame as well as the previous result.
        async function capture(time) {
            if (worker !== session) return;
            if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(capture);
            else requestAnimationFrame(capture);
            if (busy || document.hidden || video.currentTime === previousTime) return;
            busy = true;
            previousTime = video.currentTime;
            try {
                const frame = await createImageBitmap(video);
                if (worker !== session) frame.close();
                else session.postMessage({ frame, time }, [frame]);
            } catch (error) {
                if (worker === session) stop(error);
            }
        }
        capture(performance.now());
    } catch (error) {
        if (!session || worker === session) stop(error);
    }
}

document.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.code === 'Space' && worker) event.preventDefault();
    if (event.repeat) return;
    if (event.key === 'Escape') stop();
    if (event.key.toLowerCase() === 'c') {
        const demo = document.querySelector('a[href="./apps.html?gaze"]');
        if (demo) demo.click();
        else if (!worker) start();
        else if (grid.classList.contains('show')) finishCalibration();
        else if (predict) calibrate();
    }
    if (event.code === 'Space' && worker && !grid.classList.contains('show')) selection.confirm();
});

window.addEventListener('pagehide', () => stop());
window.addEventListener('resize', reset);
window.addEventListener('scroll', reset);
document.addEventListener('visibilitychange', reset);
if (new URLSearchParams(location.search).has('gaze')) start();
