const version = '0.10.21';
const cdn = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${version}`;
const modelHost = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker';

export function bounded(promise, duration, message) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), duration);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export async function createPoseModel() {
  const { FilesetResolver, PoseLandmarker } = await import(`${cdn}/vision_bundle.mjs`);
  const fileset = await FilesetResolver.forVisionTasks(`${cdn}/wasm`);
  for (const quality of ['full', 'lite']) {
    const family = `pose_landmarker_${quality}`;
    const creating = PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${modelHost}/${family}/float16/1/${family}.task`, delegate: 'CPU' },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: .39, minPosePresenceConfidence: .40, minTrackingConfidence: .41
    });
    try {
      return { model: await bounded(creating, 10500, 'Pose model timed out'), quality };
    } catch (error) {
      creating.then((late) => late.close(), () => {});
      if (quality === 'lite') throw error;
    }
  }
}

export async function startPoseEngine() {
  if (typeof Worker === 'function' && typeof createImageBitmap === 'function') {
    let worker;
    try {
      worker = new Worker(new URL('./pose-worker.js', import.meta.url));
      const pending = new Map();
      let sequence = 0;
      const request = (command, frame, time) => {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          worker.postMessage({ id, command, frame, time }, frame ? [frame] : []);
        });
      };
      worker.onmessage = ({ data }) => {
        const task = pending.get(data.id);
        if (!task) return;
        pending.delete(data.id);
        if (data.error) task.reject(new Error(data.error));
        else task.resolve(data.value);
      };
      const failAll = (error) => {
        for (const task of pending.values()) task.reject(error);
        pending.clear();
      };
      worker.onerror = () => failAll(new Error('Pose worker disconnected'));
      const quality = await bounded(request('start'), 24000, 'Pose worker timed out');
      return {
        quality, background: true,
        sample: async (frame, time) => request('sample', await createImageBitmap(frame), time),
        close: () => { failAll(new Error('Pose engine closed')); worker.terminate(); }
      };
    } catch (error) {
      worker?.terminate();
      console.info('Pose worker unavailable, using compatibility mode:', error.message);
    }
  }
  const { model, quality } = await bounded(createPoseModel(), 23000, 'Pose model unavailable');
  return { quality, background: false, sample: (frame, time) => model.detectForVideo(frame, time).landmarks[0], close: () => model.close() };
}
