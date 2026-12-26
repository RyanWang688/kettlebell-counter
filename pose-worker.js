let pose;
let modulePromise;

self.onmessage = async ({ data: { id, command, frame, time, quality, gpu } }) => {
  try {
    if (command === 'start') {
      modulePromise ??= import('./vision.mjs');
      const { createPoseModel } = await modulePromise;
      const result = await createPoseModel(quality, progress => self.postMessage({ id, progress }), gpu);
      pose = result.model;
      self.postMessage({ id, value: { quality: result.quality, delegate: result.delegate } });
    } else {
      const value = pose.detectForVideo(frame, time).landmarks[0];
      self.postMessage({ id, value });
    }
  } catch (error) {
    self.postMessage({ id, error: error.message, errorName: error.name });
  } finally {
    frame?.close();
  }
};
