const assets = new URL('./pose-assets/', import.meta.url);
export function bounded(promise, duration, message) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), duration);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export async function createPoseModel(preferredQuality = 'full') {
  const { FilesetResolver, PoseLandmarker } = await import(new URL('vision_bundle.mjs', assets).href);
  const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', assets).href);
  for (const quality of preferredQuality === 'lite' ? ['lite'] : ['full', 'lite']) {
    const family = `pose_landmarker_${quality}`;
    // Give main-thread runtimes a DOM WebGL surface separate from the frame input canvas.
    const canvas = typeof document === 'undefined' ? undefined : document.createElement('canvas');
    const creating = PoseLandmarker.createFromOptions(fileset, {
      ...(canvas ? { canvas } : {}),
      baseOptions: { modelAssetPath: new URL(`${family}.task`, assets).href, delegate: 'CPU' },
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

export async function startPoseEngine({ compatibility = false, quality: preferredQuality = 'lite' } = {}) {
  if (!compatibility && typeof Worker === 'function' && typeof createImageBitmap === 'function') {
    let worker;
    try {
      worker = new Worker(new URL('./pose-worker.js', import.meta.url));
      const pending = new Map();
      let sequence = 0;
      const request = (command, frame, time) => {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          try {
            worker.postMessage({ id, command, frame, time }, frame ? [frame] : []);
          } catch (error) {
            pending.delete(id);
            frame?.close();
            reject(error);
          }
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
  const { model, quality } = await bounded(createPoseModel(preferredQuality), preferredQuality === 'full' ? 23000 : 16000, 'Pose model unavailable');
  return { quality, background: false, sample: (frame, time) => model.detectForVideo(frame, time).landmarks[0], close: () => model.close() };
}
