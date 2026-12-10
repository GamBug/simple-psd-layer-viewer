let imglyPromise = null;

/** Lazily load the AI chunk on first use; reset the cache on failure so it can retry. */
function loadImgly() {
  if (!imglyPromise) {
    imglyPromise = import('@imgly/background-removal').catch(err => {
      imglyPromise = null;
      throw err;
    });
  }
  return imglyPromise;
}

/**
 * High-quality AI Background Removal using @imgly/background-removal.
 * Runs 100% locally in the browser using WebAssembly & ONNX Runtime AI model.
 * Completely free, no API key required, offline-capable after model cache.
 *
 * @param {HTMLCanvasElement} layerCanvas
 * @param {Function} [onProgress] - Optional progress callback (0..1)
 * @returns {Promise<boolean>}
 */
export async function removeBackground(layerCanvas, onProgress) {
  if (!layerCanvas || layerCanvas.width === 0 || layerCanvas.height === 0) {
    return false;
  }

  // Convert canvas to PNG blob
  const blob = await new Promise(resolve => layerCanvas.toBlob(resolve, 'image/png'));
  if (!blob) return false;

  try {
    // Run AI cutout model in WebAssembly
    const { removeBackground: imglyRemoveBackground } = await loadImgly();
    const resultBlob = await imglyRemoveBackground(blob, {
      progress: (key, current, total) => {
        if (onProgress && total > 0) {
          onProgress(current / total);
        }
      }
    });

    if (!resultBlob) return false;

    // Load AI result back into Image and replace layer content
    const img = new Image();
    const url = URL.createObjectURL(resultBlob);
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = (err) => reject(err || new Error('Failed to load AI result image'));
        img.src = url;
      });

      const ctx = layerCanvas.getContext('2d');
      ctx.clearRect(0, 0, layerCanvas.width, layerCanvas.height);
      ctx.drawImage(img, 0, 0, layerCanvas.width, layerCanvas.height);
    } finally {
      URL.revokeObjectURL(url);
    }
    return true;
  } catch (err) {
    console.error('AI background removal error:', err);
    throw err;
  }
}
