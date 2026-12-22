import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();

/* IEEE 802.3 CRC-32 */
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[i] = c >>> 0;
}

const crc32 = buf => {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
};

const encodePng = (width, height, rgba) => {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, {level: 9});
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
};

const hexToRgb = hex => {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
};

const blendOver = (dst, srcRgb, srcAlpha) => {
  const a = Math.max(0, Math.min(1, srcAlpha));
  const inv = 1 - a;
  dst[0] = srcRgb[0] * a + dst[0] * inv;
  dst[1] = srcRgb[1] * a + dst[1] * inv;
  dst[2] = srcRgb[2] * a + dst[2] * inv;
  dst[3] = a + dst[3] * inv;
};

/* Signed distance helpers in normalized [0, 1] coordinates */
const sdRoundBox = (px, py, cx, cy, hw, hh, r) => {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
};

const sdSegment = (px, py, ax, ay, bx, by) => {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
};

const PALETTES = {
  default: {
    bgTop: hexToRgb('#171c26'),
    bgBottom: hexToRgb('#0e1218'),
    rim: hexToRgb('#2f3a4f'),
    chevron: hexToRgb('#f1f5f9'),
    bar: hexToRgb('#38bdf8'),
    slash: null
  },
  active: {
    bgTop: hexToRgb('#0c2135'),
    bgBottom: hexToRgb('#081523'),
    rim: hexToRgb('#38bdf8'),
    chevron: hexToRgb('#38bdf8'),
    bar: hexToRgb('#22d3ee'),
    slash: null
  },
  forbidden: {
    bgTop: hexToRgb('#241219'),
    bgBottom: hexToRgb('#160b10'),
    rim: hexToRgb('#f43f5e'),
    chevron: hexToRgb('#94a3b8'),
    bar: hexToRgb('#fb7185'),
    slash: hexToRgb('#f43f5e')
  }
};

const renderIcon = (size, variant) => {
  const pal = PALETTES[variant];
  const samples = size <= 32 ? 4 : 3;
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 0.7 / size;

  const smoothAlpha = d => Math.max(0, Math.min(1, 0.5 - d / aa));

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = (x + (sx + 0.5) / samples) / size;
          const py = (y + (sy + 0.5) / samples) / size;
          const col = [0, 0, 0, 0];

          // Rounded squircle base
          const dBase = sdRoundBox(px, py, 0.5, 0.5, 0.46, 0.46, 0.21);
          const aBase = smoothAlpha(dBase);
          if (aBase > 0) {
            const t = Math.max(0, Math.min(1, py));
            const bgRgb = [
              pal.bgTop[0] * (1 - t) + pal.bgBottom[0] * t,
              pal.bgTop[1] * (1 - t) + pal.bgBottom[1] * t,
              pal.bgTop[2] * (1 - t) + pal.bgBottom[2] * t
            ];
            blendOver(col, bgRgb, aBase);

            // Subtle crisp border rim
            const rimThick = size <= 19 ? 0.045 : 0.032;
            const dRim = Math.abs(dBase + rimThick * 0.5) - rimThick * 0.5;
            blendOver(col, pal.rim, smoothAlpha(dRim) * aBase);
          }

          // Stream shaft + downward chevron
          const stroke = size <= 19 ? 0.056 : 0.046;
          const dShaft = sdSegment(px, py, 0.5, 0.23, 0.5, 0.57) - stroke;
          const dLeft = sdSegment(px, py, 0.30, 0.41, 0.5, 0.60) - stroke;
          const dRight = sdSegment(px, py, 0.70, 0.41, 0.5, 0.60) - stroke;
          const dChevron = Math.min(dShaft, dLeft, dRight);
          blendOver(col, pal.chevron, smoothAlpha(dChevron) * aBase);

          // Base signal bar
          const dBar = sdRoundBox(px, py, 0.5, 0.745, 0.27, size <= 19 ? 0.056 : 0.046, 0.04);
          blendOver(col, pal.bar, smoothAlpha(dBar) * aBase);

          // Forbidden diagonal slash
          if (pal.slash) {
            const dSlash = sdSegment(px, py, 0.23, 0.23, 0.77, 0.77) - (size <= 19 ? 0.052 : 0.042);
            blendOver(col, pal.slash, smoothAlpha(dSlash) * aBase);
          }

          // Premultiply for accurate supersample averaging
          rSum += col[0] * col[3];
          gSum += col[1] * col[3];
          bSum += col[2] * col[3];
          aSum += col[3];
        }
      }

      const n = samples * samples;
      const a = aSum / n;
      const idx = (y * size + x) * 4;
      if (a > 0) {
        rgba[idx] = Math.round(Math.min(255, Math.max(0, rSum / aSum)));
        rgba[idx + 1] = Math.round(Math.min(255, Math.max(0, gSum / aSum)));
        rgba[idx + 2] = Math.round(Math.min(255, Math.max(0, bSum / aSum)));
        rgba[idx + 3] = Math.round(Math.min(255, Math.max(0, a * 255)));
      }
    }
  }

  return encodePng(size, size, rgba);
};

const targets = [
  {dir: 'data/icons', variant: 'default', sizes: [16, 32, 38, 48, 64, 128, 256, 512]},
  {dir: 'data/icons/active', variant: 'active', sizes: [16, 19, 32, 38, 48, 64]},
  {dir: 'data/icons/forbidden', variant: 'forbidden', sizes: [16, 32]}
];

let count = 0;
for (const {dir, variant, sizes} of targets) {
  const fullDir = path.join(rootDir, dir);
  fs.mkdirSync(fullDir, {recursive: true});
  for (const size of sizes) {
    const outPath = path.join(fullDir, `${size}.png`);
    fs.writeFileSync(outPath, renderIcon(size, variant));
    count += 1;
  }
}
console.log(`Generated ${count} DFWDownloader PNG icons.`);
