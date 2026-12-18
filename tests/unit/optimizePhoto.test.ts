import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAnimatedPhoto, optimizePhoto } from '@/lib/optimizePhoto';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('photo storage payload', () => {
  it('converts a small JPEG too when a resized WebP is smaller', async () => {
    const file = new File([new Uint8Array(1000)], 'sample.jpg', { type: 'image/jpeg' });
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 2000, height: 1000, close }));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob([new Uint8Array(500)], { type: 'image/webp' })));
    const result = await optimizePhoto(file, 960);
    expect(result.name).toBe('sample.webp');
    expect(result.size).toBe(500);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 960, 480);
    expect(close).toHaveBeenCalledOnce();
  });
  it('sees the WebP animation flag and preserves APNG animation', async () => {
    const animated = new Uint8Array(21);
    animated.set([82,73,70,70], 0);
    animated.set([87,69,66,80,86,80,56,88], 8);
    animated[20] = 2;
    const apng = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,97,99,84,76,0,0,0,0]);
    expect(await isAnimatedPhoto({
      type: 'image/webp',
      slice: () => ({ arrayBuffer: async () => animated.buffer }) as Blob,
      arrayBuffer: async () => animated.buffer,
    })).toBe(true);
    expect(await isAnimatedPhoto({
      type: 'image/png', slice: () => new Blob(), arrayBuffer: async () => apng.buffer,
    })).toBe(true);
  });
  it('preserves GIF without decoding', async () => {
    const decoder = vi.fn();
    vi.stubGlobal('createImageBitmap', decoder);
    const file = new File(['gif'], 'original.gif', { type: 'image/gif' });
    expect(await optimizePhoto(file, 960)).toBe(file);
    expect(decoder).not.toHaveBeenCalled();
  });
});
