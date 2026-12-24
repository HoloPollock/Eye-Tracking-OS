import { features } from './gaze-model.js';
import { GazeSelection, MAX_GAP } from './gazelistener.js';
import { TrackingCheck, Recenter } from './tracking-check.js';

const dialog = document.createElement('dialog');
dialog.id = 'tracking-check';
dialog.setAttribute('aria-labelledby', 'check-title');
dialog.innerHTML = `
    <section class="check-panel">
        <h1 id="check-title">Tracking check</h1>
        <p class="check-guide"></p>
        <p class="check-score"></p>
        <small class="check-stats"></small>
        <div class="camera-wrap">
            <video muted playsinline id="camera"></video>
            <div id="face-box"></div>
        </div>
        <p class="check-status" role="status"></p>
        <div class="check-actions">
            <button class="check-next" type="button"></button>
            <button class="check-try" type="button" hidden>Try tracking</button>
            <button class="check-mouse" type="button">Use mouse</button>
        </div>
        <small>Camera images stay on this device.</small>
    </section>
    <div class="check-dot" aria-hidden="true"></div>
    <div class="check-foot">
        <span class="check-step" role="status"></span>
        <button class="check-exit" type="button">Exit check</button>
    </div>`;
document.body.append(dialog);

const video = dialog.querySelector('video');
const title = dialog.querySelector('h1');
const guide = dialog.querySelector('.check-guide');
const score = dialog.querySelector('.check-score');
const stats = dialog.querySelector('.check-stats');
const status = dialog.querySelector('.check-status');
const next = dialog.querySelector('.check-next');
const tryTracking = dialog.querySelector('.check-try');
const dot = dialog.querySelector('.check-dot');
const step = dialog.querySelector('.check-step');
const cursor = document.createElement('div');
cursor.id = 'eyeCursor';
document.body.append(cursor);
const selection = new GazeSelection(document.getElementById('content'), cursor);

let worker = null;
let predict = null;
let offset = { x: 0, y: 0 };
let check = null;
let state = 'off';
let lastFrame;
let watchdog;
let lastCentered;
let pointSince;
let partialFit;
let frameTimes = [];

function panel(mode, heading, instructions, action) {
    check = null;
    state = mode;
    partialFit = null;
    lastCentered = -Infinity;
    tryTracking.hidden = true;
    dialog.dataset.state = mode;
    dialog.classList.remove('ready');
    title.textContent = heading;
    guide.textContent = instructions;
    next.disabled = mode === 'ready' || mode === 'retry' || mode === 'loading';
    next.textContent = action;
    status.textContent = '';
    score.textContent = '';
    stats.textContent = '';
    if (!dialog.open) dialog.showModal();
    dialog.focus();
}

function stop(error) {
    clearInterval(watchdog);
    worker?.terminate();
    worker = null;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    check = null;
    predict = null;
    offset = { x: 0, y: 0 };
    partialFit = null;
    selection.reset();
    state = 'off';
    dialog.dataset.state = state;
    if (!error) {
        dialog.close();
        return;
    }
    const message = error.name === 'NotAllowedError'
        ? 'Allow camera access for this site in your browser, then try again.'
        : error.name === 'NotFoundError'
        ? 'Connect a camera or choose Use mouse to continue.'
        : 'Check that your camera is available and try again in a recent desktop browser.';
    panel('error', 'Tracking unavailable', message, 'Try again');
}

function prepare() {
    selection.reset();
    panel('ready', 'Tracking check',
        'Center your face in the square. Keep your head still and follow the dot with your eyes. No clicks needed.',
        'Start check');
    status.textContent = 'Looking for your eyes…';
}

function showPoint(paused = false) {
    const [x, y] = check.point;
    step.parentElement.classList.toggle('top-edge', y > .8 && x === .5);
    dot.style.left = (x * 100) + '%';
    dot.style.top = (y * 100) + '%';
    dot.style.setProperty('--fill', (check.progress * 360) + 'deg');
    dialog.classList.toggle('paused', paused);
    const msg = paused ? 'Paused · Center your face to resume'
        : check instanceof Recenter ? 'Look at the center dot'
        : (check.testing ? 'Checking your gaze' : 'Follow the dot') +
            ' · ' + (check.index + 1) + ' of ' + check.count;
    if (step.textContent !== msg) step.textContent = msg;
}

function beginCheck(extended, recenter = false) {
    partialFit = null;
    selection.reset();
    frameTimes = [];
    check = recenter ? new Recenter(innerWidth, innerHeight, predict)
        : new TrackingCheck(innerWidth, innerHeight, extended);
    if (!dialog.open) dialog.showModal();
    pointSince = performance.now();
    state = 'running';
    dialog.dataset.state = state;
    dialog.focus();
    showPoint();
}

function resume() {
    check = null;
    partialFit = null;
    state = 'active';
    dialog.dataset.state = state;
    dialog.close();
    selection.reset();
}

function complete(result) {
    if (result.status === 'centered') {
        offset = { x: result.dx, y: result.dy };
        resume();
        return;
    }
    if (result.status === 'unstable') {
        prepare();
        guide.textContent = 'The center reading was too far off or unsteady. Start a fresh check, or press C to keep your previous settings.';
        return;
    }
    if (result.status === 'passed') {
        predict = result.predict;
        offset = { x: 0, y: 0 };
        panel('passed', 'Tracking ready', 'Look at an item and press Space when it lights up. If the cursor drifts, press R and look at the center dot.', 'Continue');
    } else if (result.predict) {
        panel('retry', 'Tracking is approximate', 'Retry with nine points or try it now. If the cursor drifts, press R and look at the center dot.', 'Retry check');
        partialFit = result.predict;
        tryTracking.hidden = false;
    } else {
        const problem = result.status === 'no-fit' ? 'We couldn’t measure enough eye movement.'
            : 'The cursor was too far from the test dots.';
        panel('retry', 'Let’s try again', problem + ' Keep your head still, light your face evenly and follow the dot. Retry with nine points.', 'Retry check');
    }
    if (frameTimes.length > 1) {
        const rate = 1000 * (frameTimes.length - 1) / (frameTimes.at(-1) - frameTimes[0]);
        stats.textContent = video.videoWidth + ' × ' + video.videoHeight + ' · ' + Math.round(rate) + ' tracking frames/s';
    }
    if (Number.isFinite(result.error)) {
        score.textContent = result.hits + ' of 3 on target · Average miss ' + result.error + ' px';
    }
}

next.addEventListener('click', () => {
    if (state === 'ready' || state === 'retry') beginCheck(state === 'retry');
    else if (state === 'passed') resume();
    else if (state === 'error') start();
});
tryTracking.addEventListener('click', () => {
    predict = partialFit;
    offset = { x: 0, y: 0 };
    resume();
});
dialog.querySelector('.check-mouse').addEventListener('click', () => stop());
dialog.querySelector('.check-exit').addEventListener('click', () => predict ? resume() : stop());
dialog.addEventListener('cancel', event => {
    event.preventDefault();
    stop();
});

function onFrame({ face, time, eyes }) {
    if (document.hidden || performance.now() - time > MAX_GAP) return;
    lastFrame = performance.now();
    const { videoWidth: width, videoHeight: height } = video;
    const f = features(face, width, height);
    if (dialog.open) {
        if (!['ready', 'running', 'retry'].includes(state)) return;
        const scale = Math.min(320 / width, 240 / height);
        const centered = f && [face[468], face[473]].every(p => p &&
            Math.abs(p.x - .5) * width * scale < 79 && Math.abs(p.y - .5) * height * scale < 79);
        if (check) {
            if (time > (frameTimes.at(-1) ?? -Infinity)) frameTimes.push(time);
            if (frameTimes.length > 90) frameTimes.shift();
            const index = check.index;
            const result = check.update(centered ? f : null, time, eyes);
            if (index !== check.index) pointSince = lastFrame;
            if (result) complete(result);
            else showPoint(!centered);
        } else {
            // Let a brief blink pass without swallowing the user's click.
            if (centered) lastCentered = lastFrame;
            const ready = lastFrame - lastCentered < 350;
            next.disabled = !ready;
            dialog.classList.toggle('ready', ready);
            const msg = ready ? 'Eyes detected' : face ? 'Center your eyes inside the square' : 'Looking for your face…';
            if (status.textContent !== msg) status.textContent = msg;
        }
        return;
    }

    const point = predict?.(f, eyes);
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
        selection.update(null, time);
        return;
    }
    const clamp = n => Math.min(1, Math.max(0, n));
    selection.update({ x: clamp(point.x + offset.x) * innerWidth, y: clamp(point.y + offset.y) * innerHeight }, time);
}

async function start() {
    let session;
    panel('loading', 'Tracking check', 'Allow camera access in your browser to get started.', 'Starting…');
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
        prepare();
        lastFrame = performance.now();
        watchdog = setInterval(() => {
            if (document.hidden) return;
            const age = performance.now() - lastFrame;
            if (age > 15000) stop(new Error('Tracker stopped responding'));
            else if (check && performance.now() - pointSince > 10000) {
                prepare();
                guide.textContent = 'The camera lost track of your eyes. Center your face in the square and check your lighting, then start again.';
            } else if (age > 1000 && check) showPoint(true);
        }, 1000);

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
    if (event.code === 'Space' && (worker || dialog.open)) event.preventDefault();
    if (event.repeat) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        stop();
    } else if (event.key.toLowerCase() === 'r' && predict && !dialog.open) {
        beginCheck(false, true);
    } else if (event.key.toLowerCase() === 'c') {
        if (dialog.open) {
            if (predict) resume();
            return;
        }
        const demo = document.querySelector('a[href="./apps.html?gaze"]');
        if (demo) demo.click();
        else if (!worker) start();
        else if (predict) prepare();
    } else if (event.code === 'Space') {
        if (!dialog.open) selection.confirm();
        else if (event.target.matches('button')) event.target.click();
        else if (!check) next.click();
    }
});

window.addEventListener('pagehide', () => stop());
window.addEventListener('resize', () => {
    if (check) prepare();
    selection.reset();
});
window.addEventListener('scroll', () => selection.reset());
document.addEventListener('visibilitychange', () => {
    frameTimes = [];
    check?.restartPoint();
    pointSince = performance.now();
    lastFrame = performance.now();
    selection.reset();
});
if (new URLSearchParams(location.search).has('gaze')) start();
