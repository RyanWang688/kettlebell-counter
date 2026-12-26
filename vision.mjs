import { download } from './download.mjs';

const assets = new URL('./pose-assets/', import.meta.url);
// Decompressed sizes of the pinned MediaPipe files, for progress only.
const runtimeBytes = 9574032;
const modelBytes = { full: 9398198, lite: 5777746 };
export function bounded(promise, duration, message) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), duration);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

// The deadline restarts whenever the work reports progress.
function progressing(duration, message) {
  let timer, expire;
  const expired = new Promise((_, reject) => { expire = () => reject(new Error(message)); });
  expired.catch(() => {});
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(expire, duration);
  };
  alive();
  return { alive, wait: promise => Promise.race([promise, expired]).finally(() => clearTimeout(timer)) };
}

async function loadPoseModel(preferredQuality, onProgress, gpu) {
  const { FilesetResolver, PoseLandmarker } = await import(new URL('vision_bundle.mjs', assets).href);
  const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', assets).href);
  const total = runtimeBytes + modelBytes[preferredQuality];
  let received = 0;
  const onBytes = bytes => {
    received += bytes;
    onProgress?.(Math.min(.99, received / total));
  };
  const modelUrl = quality => new URL(`pose_landmarker_${quality}.task`, assets).href;
  const firstModel = download(modelUrl(preferredQuality), { onBytes });
  firstModel.catch(() => {});
  const runtime = await download(fileset.wasmBinaryPath, { onBytes });
  // Download time must not count against the initialization deadline.
  fileset.wasmBinaryPath = URL.createObjectURL(new Blob([runtime], { type: 'application/wasm' }));
  try {
    return await initializePoseModel(PoseLandmarker, fileset, preferredQuality,
      quality => quality === preferredQuality ? firstModel : download(modelUrl(quality), { onBytes }), onProgress, gpu);
  } finally {
    URL.revokeObjectURL(fileset.wasmBinaryPath);
  }
}

async function initializePoseModel(PoseLandmarker, fileset, preferredQuality, modelFile, onProgress, gpu) {
  const attempts = (preferredQuality === 'lite' ? ['lite'] : ['full', 'lite']).map(quality => [quality, 'CPU']);
  if (gpu) attempts.unshift([preferredQuality, 'GPU']);
  for (const [quality, delegate] of attempts) {
    const modelAssetBuffer = new Uint8Array(await modelFile(quality));
    onProgress?.(1);
    // Give main-thread runtimes a DOM WebGL surface separate from the frame input canvas.
    const canvas = typeof document === 'undefined' ? undefined : document.createElement('canvas');
    const creating = PoseLandmarker.createFromOptions(fileset, {
      ...(canvas ? { canvas } : {}),
      baseOptions: { modelAssetBuffer, delegate },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: .39, minPosePresenceConfidence: .40, minTrackingConfidence: .41
    });
    try {
      return { model: await bounded(creating, 10500, 'Pose model timed out'), quality, delegate };
    } catch (error) {
      creating.then((late) => late.close(), () => {});
      if (quality === 'lite' && delegate === 'CPU') throw error;
    }
  }
}

export function createPoseModel(preferredQuality = 'full', onProgress, gpu = false) {
  return loadPoseModel(preferredQuality, onProgress, gpu);
}

export async function startPoseEngine({ compatibility = false, quality: preferredQuality = 'lite', onProgress, gpu = false } = {}) {
  if (!compatibility && typeof Worker === 'function' && typeof createImageBitmap === 'function') {
    let worker;
    try {
      worker = new Worker(new URL('./pose-worker.js', import.meta.url));
      const pending = new Map();
      let sequence = 0;
      const request = (command, frame, time, options) => {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          try {
            worker.postMessage({ id, command, frame, time, ...options }, frame ? [frame] : []);
          } catch (error) {
            pending.delete(id);
            frame?.close();
            reject(error);
          }
        });
      };
      const startup = progressing(24000, 'Pose worker timed out');
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) {
          startup.alive();
          onProgress?.(data.progress);
          return;
        }
        const task = pending.get(data.id);
        if (!task) return;
        pending.delete(data.id);
        if (data.error) task.reject(Object.assign(new Error(data.error), { name: data.errorName }));
        else task.resolve(data.value);
      };
      const failAll = (error) => {
        for (const task of pending.values()) task.reject(error);
        pending.clear();
      };
      worker.onerror = () => failAll(new Error('Pose worker disconnected'));
      const { quality, delegate } = await startup.wait(request('start', undefined, undefined, { quality: preferredQuality, gpu }));
      return {
        quality, delegate, background: true,
        sample: async (frame, time) => request('sample', await createImageBitmap(frame), time),
        close: () => { failAll(new Error('Pose engine closed')); worker.terminate(); }
      };
    } catch (error) {
      worker?.terminate();
      // Another runtime would need the same files over the same connection.
      if (error.name === 'DownloadError') throw error;
      console.info('Pose worker unavailable, using compatibility mode:', error.message);
    }
  }
  const startup = progressing(preferredQuality === 'full' ? 23000 : 16000, 'Pose model unavailable');
  const { model, quality, delegate } = await startup.wait(createPoseModel(preferredQuality, value => {
    startup.alive();
    onProgress?.(value);
  }, gpu));
  return { quality, delegate, background: false, sample: (frame, time) => model.detectForVideo(frame, time).landmarks[0], close: () => model.close() };
}
