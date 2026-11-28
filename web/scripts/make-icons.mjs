// Draws the app icons (a face outline with a caption under it) as PNG files.
// Run once with "node scripts/make-icons.mjs"; the results are kept in public/.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, sum]);
}

const BG = [16, 24, 40], WHITE = [255, 255, 255], GREEN = [76, 208, 125], INK = [16, 24, 40];

// Distance to the edge of a rounded rectangle (negative inside)
function roundedRect(x, y, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(x - cx) - halfW + r, dy = Math.abs(y - cy) - halfH + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

// Colour of one point; x and y run from 0 to 1
function colourAt(x, y) {
  const head = Math.abs(Math.hypot(x - 0.5, y - 0.33) - 0.13);
  if (head < 0.022) return GREEN;
  if (roundedRect(x, y, 0.5, 0.64, 0.3, 0.115, 0.05) < 0) {
    if (roundedRect(x, y, 0.5, 0.605, 0.22, 0.02, 0.02) < 0) return INK;
    if (roundedRect(x, y, 0.44, 0.675, 0.16, 0.02, 0.02) < 0) return INK;
    return WHITE;
  }
  return BG;
}

function png(size) {
  const SS = 3; // samples per pixel side, for smooth edges
  const row = size * 3 + 1;
  const raw = Buffer.alloc(row * size);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colourAt((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size);
          sum[0] += c[0]; sum[1] += c[1]; sum[2] += c[2];
        }
      }
      const at = py * row + 1 + px * 3;
      for (let i = 0; i < 3; i++) raw[at + i] = Math.round(sum[i] / (SS * SS));
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [180, 192, 512]) writeFileSync(join(out, `icon-${size}.png`), png(size));
console.log('Icons written to ' + out);
