/**
 * Compress an image file or dataURL before upload.
 * mode='photo' — camera/checkin photos: max 1600px long side, target ≤900 KB.
 * mode='scan'  — Z-report / receipts: max 2200px, target ≤1 MB, quality ≥0.6 (text must stay readable).
 * Returns original File if already within target, not an image, or decode fails (PDF, HEIC without browser support).
 */
export async function compressImage(input: File | string, mode: 'photo' | 'scan'): Promise<File> {
  let file: File;
  if (typeof input === 'string') {
    const arr = input.split(',');
    const mime = arr[0].match(/:(.*?);/)?.[1] ?? 'image/jpeg';
    const binary = atob(arr[1] ?? '');
    const u8 = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) u8[i] = binary.charCodeAt(i);
    file = new File([u8], 'photo.jpg', { type: mime });
  } else {
    file = input;
  }

  if (!file.type.startsWith('image/') || file.type === 'image/heic') return file;

  const targetBytes = mode === 'photo' ? 900_000 : 1_000_000;
  if (file.size <= targetBytes) return file;

  const maxLong   = mode === 'photo' ? 1600 : 2200;
  const minQ      = mode === 'photo' ? 0.5  : 0.6;
  const startQ    = 0.82;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file;
  }

  const { width, height } = bitmap;
  const long = Math.max(width, height);
  let w = width, h = height;
  if (long > maxLong) {
    const scale = maxLong / long;
    w = Math.round(width * scale);
    h = Math.round(height * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) { bitmap.close(); return file; }
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const baseName = (typeof input === 'string' ? 'photo' : file.name).replace(/\.[^.]+$/, '') + '.jpg';

  let q = startQ;
  while (q >= minQ) {
    const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', q));
    if (!blob) break;
    if (blob.size <= targetBytes || q <= minQ) {
      return new File([blob], baseName, { type: 'image/jpeg' });
    }
    q = Math.round((q - 0.08) * 100) / 100;
  }

  const finalBlob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', minQ));
  if (finalBlob) return new File([finalBlob], baseName, { type: 'image/jpeg' });
  return file;
}

export function fmtBytes(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + ' МБ';
  return Math.round(n / 1000) + ' КБ';
}
