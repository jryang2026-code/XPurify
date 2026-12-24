import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(__dirname, '..');
const ICON_DIR = resolve(ROOT, 'public', 'icons');
const SIZES = [16, 32, 48, 128];

// CRC32 table for valid PNG chunk encoding
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / lenSq);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function sampleIconPixel(u, v) {
  // Normalized coordinates in [-1, 1]
  const x = u * 2 - 1;
  const y = v * 2 - 1;

  // Rounded square badge SDF
  const r = 0.34;
  const b = 0.88 - r;
  const qx = Math.abs(x) - b;
  const qy = Math.abs(y) - b;
  const badgeDist =
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;

  if (badgeDist > 0.02) {
    return [0, 0, 0, 0];
  }

  // Background deep navy-indigo gradient
  const gradT = clamp01(u * 0.55 + v * 0.45);
  let cr = lerp(15, 22, gradT);
  let cg = lerp(23, 33, gradT);
  let cb = lerp(42, 62, gradT);
  const ca = badgeDist <= 0 ? 1 : clamp01(1 - badgeDist / 0.02);

  // Subtle cyan-violet radial glow near center
  const radial = clamp01(1 - Math.hypot(x * 0.9, y * 0.9) / 0.95);
  cr = lerp(cr, 38, radial * 0.45);
  cg = lerp(cg, 118, radial * 0.45);
  cb = lerp(cb, 210, radial * 0.55);

  // Subtle glowing rim border
  if (badgeDist > -0.075 && badgeDist <= 0) {
    const rimT = clamp01((u + (1 - v)) * 0.5);
    const rr = lerp(56, 129, rimT);
    const rg = lerp(189, 140, rimT);
    const rb = lerp(248, 248, rimT);
    cr = lerp(cr, rr, 0.72);
    cg = lerp(cg, rg, 0.72);
    cb = lerp(cb, rb, 0.72);
  }

  // Stylized "X" emblem in crisp white-cyan
  const d1 = distToSegment(x, y, -0.42, -0.44, 0.42, 0.44);
  const d2 = distToSegment(x, y, 0.42, -0.44, -0.42, 0.44);
  const strokeWidth = 0.135;

  // Primary slash (\): bright clean white-sky
  if (d1 < strokeWidth) {
    const t = clamp01((v + 0.1) * 0.9);
    cr = lerp(248, 224, t);
    cg = lerp(250, 242, t);
    cb = lerp(252, 254, t);
  }
  // Secondary slash (/): vibrant cyan-indigo purify beam
  if (d2 < strokeWidth * 0.88) {
    const t = clamp01((u + 0.1) * 0.85);
    const sr = lerp(56, 129, t);
    const sg = lerp(189, 140, t);
    const sb = lerp(248, 248, t);
    const blend = d1 < strokeWidth ? 0.45 : 0.95;
    cr = lerp(cr, sr, blend);
    cg = lerp(cg, sg, blend);
    cb = lerp(cb, sb, blend);
  }

  // Four-point purify sparkle at top-right of X
  const sx = x - 0.47;
  const sy = y + 0.47;
  const starDist = Math.abs(sx) * Math.abs(sy);
  const starRadius = Math.hypot(sx, sy);
  if (starRadius < 0.22 && (starDist < 0.0045 || starRadius < 0.055)) {
    cr = 255;
    cg = 255;
    cb = 255;
  }

  return [cr, cg, cb, ca * 255];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 32 ? 4 : 3; // supersampling grid

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const [pr, pg, pb, pa] = sampleIconPixel(u, v);
          const w = pa / 255;
          r += pr * w;
          g += pg * w;
          b += pb * w;
          a += pa;
        }
      }

      const samples = ss * ss;
      const outA = a / samples;
      const idx = (y * size + x) * 4;
      if (outA > 0.5) {
        const weightSum = a / 255;
        rgba[idx] = Math.min(255, Math.round(r / weightSum));
        rgba[idx + 1] = Math.min(255, Math.round(g / weightSum));
        rgba[idx + 2] = Math.min(255, Math.round(b / weightSum));
        rgba[idx + 3] = Math.min(255, Math.round(outA));
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }

  return encodePng(size, size, rgba);
}

export function generateAllIcons(targetDir = ICON_DIR) {
  mkdirSync(targetDir, { recursive: true });
  const generated = [];
  for (const size of SIZES) {
    const filePath = resolve(targetDir, `icon${size}.png`);
    const png = renderIcon(size);
    writeFileSync(filePath, png);
    generated.push({ size, filePath, bytes: png.length });
  }
  return generated;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = generateAllIcons();
  for (const item of results) {
    console.log(`Generated icon${item.size}.png (${item.bytes} bytes) -> ${item.filePath}`);
  }
}
