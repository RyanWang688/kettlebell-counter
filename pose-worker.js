let pose;
let modulePromise;

self.onmessage = async ({ data: { id, command, frame, time } }) => {
  try {
    if (command === 'start') {
      modulePromise ??= import('./vision.mjs');
      const { createPoseModel } = await modulePromise;
      const result = await createPoseModel();
      pose = result.model;
      self.postMessage({ id, value: result.quality });
    } else {
      const value = pose.detectForVideo(frame, time).landmarks[0];
      self.postMessage({ id, value });
    }
  } catch (error) {
    self.postMessage({ id, error: error.message });
  } finally {
    frame?.close();
  }
};
