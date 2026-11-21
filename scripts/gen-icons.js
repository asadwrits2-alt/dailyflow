'use strict';
/**
 * Generates DailyFlow PWA icons (indigo tile + white ring/checkmark) as PNGs
 * using only Node's zlib — no image libraries needed. Re-run any time:
 *   node scripts/gen-icons.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* geometry helpers */
function distSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function render(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const bg1 = [99, 102, 241];  // #6366f1
  const bg2 = [67, 56, 202];   // #4338ca
  const cx = size / 2, cy = size / 2;
  const scale = size / 512;
  const ringR = 300 * scale;
  const ringW = 42 * scale;
  const checkW = 46 * scale;
  const shrink = maskable ? 1.18 : 1.0; // keep glyph inside safe zone for maskable
  const corner = maskable ? 0 : 76 * scale; // rounded corner radius (transparent corners)

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      let r, g, b, a = 255;
      // vertical gradient background
      const t = y / size;
      r = bg1[0] + (bg2[0] - bg1[0]) * t;
      g = bg1[1] + (bg2[1] - bg1[1]) * t;
      b = bg1[2] + (bg2[2] - bg1[2]) * t;
      if (!maskable) {
        // rounded corners → transparent
        const ex = Math.min(x, size - 1 - x), ey = Math.min(y, size - 1 - y);
        if (ex < corner && ey < corner) {
          const d = Math.hypot(corner - ex, corner - ey);
          if (d > corner) { a = 0; }
          else if (d > corner - 1.5) { a = Math.round(255 * (corner - d) / 1.5); }
        }
      }
      if (a > 0) {
        const px = (x - cx) / shrink, py = (y - cy) / shrink;
        const dr = Math.abs(Math.hypot(px, py) - ringR); // ring band
        const d1 = distSeg(px, py, -110 * scale, 20 * scale, -30 * scale, 105 * scale);
        const d2 = distSeg(px, py, -30 * scale, 105 * scale, 130 * scale, -100 * scale);
        const inRing = dr < ringW / 2;
        const inCheck = d1 < checkW / 2 || d2 < checkW / 2;
        if (inRing || inCheck) { r = g = b = 255; }
      }
      rgba[i] = Math.round(r); rgba[i + 1] = Math.round(g); rgba[i + 2] = Math.round(b); rgba[i + 3] = a;
    }
  }
  return encodePNG(size, size, rgba);
}

const outDir = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(outDir, `icon-${size}.png`), render(size, false));
  fs.writeFileSync(path.join(outDir, `icon-maskable-${size}.png`), render(size, true));
}
console.log('icons generated in', outDir);
