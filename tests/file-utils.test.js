import { describe, it, expect, vi } from 'vitest';
import {
  stripExtension,
  isPsdFile,
  isImageFile,
  classifyDroppedFile,
  getDroppedFileHandle
} from '../src/file-utils.js';

describe('stripExtension', () => {
  it('removes only the last extension', () => {
    expect(stripExtension('photo.final.png')).toBe('photo.final');
    expect(stripExtension('a.psd')).toBe('a');
  });

  it('leaves names without an extension untouched', () => {
    expect(stripExtension('README')).toBe('README');
  });
});

describe('file classification', () => {
  it('detects PSD files case-insensitively', () => {
    expect(isPsdFile({ name: 'ART.PSD' })).toBe(true);
    expect(isPsdFile({ name: 'art.png' })).toBe(false);
  });

  it('detects image mime types', () => {
    expect(isImageFile({ type: 'image/png' })).toBe(true);
    expect(isImageFile({ type: 'text/plain' })).toBe(false);
  });

  it('classifies psd before image, and rejects others', () => {
    expect(classifyDroppedFile({ name: 'a.psd', type: 'image/vnd.adobe.photoshop' })).toBe('psd');
    expect(classifyDroppedFile({ name: 'a.png', type: 'image/png' })).toBe('image');
    expect(classifyDroppedFile({ name: 'a.txt', type: 'text/plain' })).toBeNull();
    expect(classifyDroppedFile(undefined)).toBeNull();
  });
});

describe('getDroppedFileHandle', () => {
  it('returns null without an item or API', async () => {
    expect(await getDroppedFileHandle(null)).toBeNull();
    expect(await getDroppedFileHandle({})).toBeNull();
  });

  it('returns file handles only', async () => {
    const file = { kind: 'file' };
    expect(await getDroppedFileHandle({ getAsFileSystemHandle: async () => file })).toBe(file);
    expect(await getDroppedFileHandle({ getAsFileSystemHandle: async () => ({ kind: 'directory' }) })).toBeNull();
  });

  it('swallows API errors and returns null', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const item = { getAsFileSystemHandle: async () => { throw new Error('nope'); } };
    expect(await getDroppedFileHandle(item)).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
