import { downloadMediaChunks } from './localCache';

interface VidTryAndroidBridge {
  startSave(filename: string, mimeType: string): boolean;
  writeChunk(base64Chunk: string): boolean;
  finishSave(): boolean;
}

function arrayBufferToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function saveViaAndroidBridge(
  bridge: VidTryAndroidBridge,
  blob: Blob,
  filename: string,
  mimeType: string
): Promise<boolean> {
  if (!bridge.startSave(filename, mimeType)) return false;
  const sliceSize = 384 * 1024;
  for (let offset = 0; offset < blob.size; offset += sliceSize) {
    const ab = await blob.slice(offset, offset + sliceSize).arrayBuffer();
    const b64 = arrayBufferToBase64(new Uint8Array(ab));
    if (!bridge.writeChunk(b64)) return false;
  }
  return bridge.finishSave();
}

export function saveBlobToDevice(blob: Blob, filename: string): void {
  if (!blob || blob.size === 0) {
    throw new Error('Le fichier reçu est vide.');
  }
  const safeName = filename && filename.trim() ? filename.trim() : 'video.mp4';
  const lower = safeName.toLowerCase();
  const fallbackMime = lower.endsWith('.webm')
    ? 'video/webm'
    : lower.endsWith('.mov')
      ? 'video/quicktime'
      : lower.endsWith('.mp3')
        ? 'audio/mpeg'
        : lower.endsWith('.m4a')
          ? 'audio/mp4'
          : 'video/mp4';
  const typedBlob = blob.type ? blob : new Blob([blob], { type: fallbackMime });

  const androidBridge = (window as unknown as { VidTryAndroid?: VidTryAndroidBridge })
    .VidTryAndroid;
  if (androidBridge && typeof androidBridge.startSave === 'function') {
    void saveViaAndroidBridge(androidBridge, typedBlob, safeName, typedBlob.type || fallbackMime);
    return;
  }

  const objectUrl = URL.createObjectURL(typedBlob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 30000);
}

export async function saveMediaToDevice(
  url: string,
  filename: string,
  onProgress?: (percent: number | null) => void
): Promise<void> {
  const { blob } = await downloadMediaChunks({
    fileUrl: url,
    filename,
    onProgress,
  });
  onProgress?.(100);
  saveBlobToDevice(blob, filename);
}
