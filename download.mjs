// A slow connection is not a failure. Give up only when bytes stop arriving.
export async function download(url, { stall = 15000, onBytes } = {}) {
  const controller = new AbortController();
  let timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), stall);
  };
  const failed = cause => Object.assign(new Error('Download interrupted: ' + url, { cause }), { name: 'DownloadError' });
  alive();
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    if (!response.body?.getReader) {
      const buffer = await response.arrayBuffer();
      onBytes?.(buffer.byteLength);
      return buffer;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      chunks.push(value);
      size += value.length;
      onBytes?.(value.length);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return bytes.buffer;
  } catch (error) {
    throw failed(error);
  } finally {
    clearTimeout(timer);
  }
}
