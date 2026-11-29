// imageOrientation 'from-image' applies the phone's EXIF rotation, so photos are never shown or analysed sideways.
const bitmap = (file) => createImageBitmap(file, { imageOrientation: 'from-image' });

async function encode(bmp, max, quality) {
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
  if (!blob) throw new Error('Could not process this image');
  return { blob, w, h };
}

/**
 * Downscale an image to max `max` px on the long side as JPEG (faster, cheaper AI analysis). Returns { file, width, height }
 * where width/height are the ORIGINAL pixel size (used to flag low-resolution photos). Originals are still uploaded as evidence.
 */
export async function resizeImage(file, max = 1280, quality = 0.85) {
  const bmp = await bitmap(file);
  const width = bmp.width, height = bmp.height;
  const { blob } = await encode(bmp, max, quality);
  bmp.close?.();
  return { file: new File([blob], 'analysis.jpg', { type: 'image/jpeg' }), width, height };
}

const DIRECT = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Makes a photo uploadable without changing it when possible: JPG/PNG/WEBP within the size limit are returned untouched
 * (byte-identical evidence). Larger photos, and formats the server does not accept (e.g. HEIC on iPhone, when the browser can
 * decode it), are re-encoded as JPEG with orientation applied. Returns { file, converted } or throws a readable error.
 */
export async function prepareImageForUpload(file, maxBytes) {
  if (DIRECT.includes(file.type) && file.size <= maxBytes) return { file, converted: false };
  let bmp;
  try { bmp = await bitmap(file); } catch {
    throw new Error(`"${file.name}" could not be read. HEIC/HEIF photos: choose "Most Compatible" in the camera settings, or use "Capture live photo".`);
  }
  try {
    for (const [max, q] of [[2560, 0.85], [2048, 0.8], [1600, 0.75]]) {
      const { blob } = await encode(bmp, max, q);
      if (blob.size <= maxBytes) return { file: new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified }), converted: true };
    }
  } finally { bmp.close?.(); }
  throw new Error(`"${file.name}" is too large even after compression.`);
}
