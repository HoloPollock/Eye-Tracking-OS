// Keep synchronous inference off the UI thread. The main thread sends only one
// frame at a time, so a slower machine never builds up a backlog of old looks.
import { FaceLandmarker, FilesetResolver } from './vendor/mediapipe/vision_bundle.mjs';

const base = new URL('./vendor/mediapipe', import.meta.url);
const files = await FilesetResolver.forVisionTasks(base.href, true);
const detector = await FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: base + '/face_landmarker.task' },
    runningMode: 'VIDEO',
    numFaces: 1
});

self.onmessage = ({ data: { frame, time } }) => {
    try {
        const result = detector.detectForVideo(frame, time);
        self.postMessage({ face: result.faceLandmarks[0], time });
    } finally {
        frame.close();
    }
};
self.postMessage({ ready: true });
