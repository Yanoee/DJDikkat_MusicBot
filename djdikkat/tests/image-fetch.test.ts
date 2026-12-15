// Remote card images — `npm test`. No network: the size is read from hand-made
// file headers, so a picture that claims to be huge is refused before decoding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { MAX_IMAGE_SIDE, decodable, decodeCapped, imageSize, safeImageUrl, shrink } from '../src/lib/image-fetch.ts';

const png = (w: number, h: number) => {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const gif = (w: number, h: number) => {
  const b = Buffer.alloc(13);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
};
// SOI, an APP0 segment to skip, then the SOF0 frame header with height and width
const jpeg = (w: number, h: number) => Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14),
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03]), Buffer.alloc(16)
]);
const webp = (w: number, h: number) => {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'ascii');
  b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii');
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
};

test('the pixel size comes from PNG, GIF, JPEG and WebP headers', () => {
  assert.deepEqual(imageSize(png(640, 480)), { width: 640, height: 480 });
  assert.deepEqual(imageSize(gif(32, 16)), { width: 32, height: 16 });
  assert.deepEqual(imageSize(jpeg(1280, 720)), { width: 1280, height: 720 });
  assert.deepEqual(imageSize(webp(3000, 2000)), { width: 3000, height: 2000 });
});

test('unknown formats and cut-off headers have no size', () => {
  assert.equal(imageSize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(imageSize(png(10, 10).subarray(0, 18)), null);
  assert.equal(imageSize(jpeg(10, 10).subarray(0, 22)), null);
  assert.equal(imageSize(Buffer.alloc(0)), null);
});

test('only pictures up to 4096 px a side are decoded', async () => {
  assert.equal(MAX_IMAGE_SIDE, 4096);
  assert.equal(decodable(png(4096, 4096)), true);
  assert.equal(decodable(png(4097, 10)), false);
  assert.equal(decodable(jpeg(10, 30000)), false);
  assert.equal(decodable(webp(16000, 16000)), false);
  assert.equal(decodable(png(0, 10)), false);
  // A tiny file claiming 30000×30000 never reaches the decoder.
  assert.equal(await decodeCapped(png(30000, 30000)), null);
});

test('a real picture decodes, and shrink keeps the shape at the longer side', async () => {
  const canvas = createCanvas(1000, 500);
  canvas.getContext('2d').fillRect(0, 0, 1000, 500);
  const img = await decodeCapped(await canvas.encode('png'));
  assert.ok(img);
  const small = await shrink(img, 640);
  assert.equal(small.width, 640);
  assert.equal(small.height, 320);
  assert.equal(await shrink(img, 2000), img);
});

test('image URLs: https on a real host name only', () => {
  assert.ok(safeImageUrl('https://i.ytimg.com/vi/abc/hqdefault.jpg'));
  for (const url of ['http://i.ytimg.com/a.jpg', 'https://127.0.0.1/a.png', 'https://[::1]/a.png', 'https://localhost/a.png',
    'https://x.localhost/a.png', 'https://localhost./a.png', 'https://user:pw@example.com/a.png', 'file:///etc/passwd', 'nonsense']) {
    assert.equal(safeImageUrl(url), null, url);
  }
});
