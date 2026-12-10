// Pure file-name / file-type helpers shared by open, drop and paste flows.
export function stripExtension(name) {
  return name.replace(/\.[^/.]+$/, '');
}

export function isPsdFile(file) {
  return file.name.toLowerCase().endsWith('.psd');
}

export function isImageFile(file) {
  return file.type.startsWith('image/');
}

// Returns 'psd' | 'image' | null (PSD wins over a generic MIME type).
export function classifyDroppedFile(file) {
  if (!file) return null;
  if (isPsdFile(file)) return 'psd';
  if (isImageFile(file)) return 'image';
  return null;
}

// Must be called synchronously inside the drop event: the DataTransferItem
// payload is no longer readable once the event dispatch has returned.
export async function getDroppedFileHandle(item) {
  if (!item || !('getAsFileSystemHandle' in item)) return null;
  try {
    const handle = await item.getAsFileSystemHandle();
    return handle && handle.kind === 'file' ? handle : null;
  } catch (err) {
    console.warn('Dropped item has no writable file handle; Ctrl+S will open Save As:', err);
    return null;
  }
}
