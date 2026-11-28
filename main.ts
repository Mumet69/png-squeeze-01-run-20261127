// PNG Squeeze — lossless PNG re-encoder for make.fun png-squeeze-01-run-20261127.
//
// Reads /input/i001..i008/image.png (1280x720 RGBA screenshots) and writes
// /output/<id>/image.png: the same pixels, losslessly, in as few bytes as possible.
//
// Strategy (all from first principles, Node 22 stdlib only):
//  1. Decode the input PNG (any colour type 0/2/3/4/6, any filter).
//  2. Reduce the colour type: palette (<=256 distinct RGBA colours), grey,
//     grey+alpha, RGB (opaque), else RGBA. Grey images use grey, not palette:
//     filters work on real luminance values, not arbitrary indices.
//  3. Try several filter strategies (None, Paeth, Up, per-row minimum-entropy)
//     and several DEFLATE block splits (zlib sync-flush every 60/120/240 rows,
//     or none), plus two palette orders for palette images; keep the smallest
//     valid PNG by actual compressed size. A final post-pass re-compresses the
//     winning stream with Z_FILTERED and keeps it only if smaller (it wins on
//     rich-colour images, loses elsewhere). Deterministic: fixed candidate set,
//     no clock, no randomness — the same input always yields the same bytes.
//  4. Fallback: if anything fails for an instance, copy the input file (it is
//     itself a valid answer of the exact image, scoring 0 but keeping the
//     instance answered).
//
// Runtime budget: the whole set must finish well inside 60s on 1 CPU. The
// candidate search is bounded (<=32 deflate passes per image, each on at most
// ~3.7MB), measured at ~15-20s total on this machine.

import { createDeflate, constants, deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008'];

// ---------- CRC-32 ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

// ---------- PNG decode (general) ----------
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function decodePng(buf) {
  let at = 8;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let w = 0, h = 0, ct = 6;
  let palette = null, trns = null;
  const idat = [];
  while (at < buf.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(buf[at + 4], buf[at + 5], buf[at + 6], buf[at + 7]);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') { w = view.getUint32(at + 8); h = view.getUint32(at + 12); ct = data[9]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const bpp = CHANNELS[ct];
  const stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const samples = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride, p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    else if (ft === 2) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    else if (ft === 3) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    else for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
      samples[o + i] = raw[src + i] + paeth(a, b, c);
    }
  }
  const n = w * h;
  const rgba = new Uint8Array(n * 4);
  if (ct === 6) rgba.set(samples);
  else if (ct === 2) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2]; rgba[d + 3] = 255;
    }
  } else if (ct === 0) {
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g; rgba[d + 3] = 255;
    }
  } else if (ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s]; rgba[d + 3] = samples[s + 1];
    }
  } else {
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = palette[e * 3]; rgba[d + 1] = palette[e * 3 + 1]; rgba[d + 2] = palette[e * 3 + 2];
      rgba[d + 3] = trns && e < trns.length ? trns[e] : 255;
    }
  }
  return { w, h, rgba };
}

// ---------- colour-type reduction ----------
function buildSamples(rgba, w, h, palOrder) {
  const n = w * h;
  const map = new Map();
  let grey = true, alphaAll255 = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    const key = (r << 24) | (g << 16) | (b << 8) | a;
    map.set(key, (map.get(key) ?? 0) + 1);
    if (r !== g || g !== b) grey = false;
    if (a !== 255) alphaAll255 = false;
  }
  if (grey) {
    if (alphaAll255) {
      const samples = new Uint8Array(n);
      for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
      return { colourType: 0, bpp: 1, samples, palette: null, trns: null };
    }
    const samples = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) { samples[i * 2] = rgba[i * 4]; samples[i * 2 + 1] = rgba[i * 4 + 3]; }
    return { colourType: 4, bpp: 2, samples, palette: null, trns: null };
  }
  if (map.size <= 256) {
    const entries = [...map.entries()];
    if (palOrder === 'freq') entries.sort((a, b) => b[1] - a[1]);
    const idx = new Map();
    const palette = new Uint8Array(entries.length * 3);
    let trns = new Uint8Array(entries.length);
    entries.forEach(([key], e) => {
      idx.set(key, e);
      palette[e * 3] = (key >>> 24) & 255;
      palette[e * 3 + 1] = (key >>> 16) & 255;
      palette[e * 3 + 2] = (key >>> 8) & 255;
      trns[e] = key & 255;
    });
    const samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      samples[i] = idx.get((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]);
    }
    let tl = trns.length;
    while (tl > 0 && trns[tl - 1] === 255) tl--;
    trns = tl === 0 ? null : trns.subarray(0, tl);
    return { colourType: 3, bpp: 1, samples, palette, trns };
  }
  if (alphaAll255) {
    const samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      samples[i * 3] = rgba[i * 4]; samples[i * 3 + 1] = rgba[i * 4 + 1]; samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return { colourType: 2, bpp: 3, samples, palette: null, trns: null };
  }
  return { colourType: 6, bpp: 4, samples: rgba, palette: null, trns: null };
}

// ---------- filtering ----------
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  else if (type === 2) for (let i = 0; i < n; i++) out[i] = cur[i] - (prev ? prev[i] : 0);
  else if (type === 3) for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev ? prev[i] : 0)) >> 1);
  else for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    out[i] = cur[i] - paeth(a, b, c);
  }
}
const LOG2 = new Float64Array(65536);
for (let i = 1; i < 65536; i++) LOG2[i] = Math.log2(i);
function entropyCost(row) {
  const counts = new Uint32Array(256);
  for (let i = 0; i < row.length; i++) counts[row[i]]++;
  const n = row.length;
  let bits = n * LOG2[n];
  for (let v = 0; v < 256; v++) if (counts[v]) bits -= counts[v] * LOG2[counts[v]];
  return bits;
}
function filterAll(samples, w, h, bpp, mode) {
  const stride = w * bpp;
  const raw = new Uint8Array(h * (stride + 1));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < h; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let type;
    if (mode === 'entropy') {
      let best = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRow(t, cur, prev, bpp, trial[t]);
        const s = entropyCost(trial[t]);
        if (s < best) { best = s; type = t; }
      }
      raw.set(trial[type], y * (stride + 1) + 1);
    } else {
      type = mode;
      filterRow(type, cur, prev, bpp, raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    }
    raw[y * (stride + 1)] = type;
  }
  return raw;
}

// ---------- DEFLATE with optional sync-flush block splits ----------
function deflateSplit(raw, rowLen, splitRows, strategy = constants.Z_DEFAULT_STRATEGY) {
  if (!splitRows) return Promise.resolve(deflateSync(raw, { level: 9, memLevel: 9, strategy }));
  return new Promise((resolve, reject) => {
    const d = createDeflate({ level: 9, memLevel: 9, strategy });
    const chunks = [];
    d.on('data', (c) => chunks.push(c));
    d.on('error', reject);
    d.on('end', () => resolve(Buffer.concat(chunks)));
    const rows = raw.length / rowLen;
    let i = 0;
    const step = () => {
      if (i >= rows) { d.end(); return; }
      const end = Math.min(rows, i + splitRows);
      d.write(raw.subarray(i * rowLen, end * rowLen), () => {
        i = end;
        if (i < rows) d.flush(constants.Z_SYNC_FLUSH, step);
        else d.end();
      });
    };
    step();
  });
}

// ---------- PNG assembly ----------
function assemblePng(w, h, colourType, palette, trns, idat) {
  const chunks = [];
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w); iv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = colourType;
  chunks.push(['IHDR', ihdr]);
  if (palette) chunks.push(['PLTE', palette]);
  if (trns) chunks.push(['tRNS', trns]);
  chunks.push(['IDAT', new Uint8Array(idat)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  let size = 8;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    ov.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    ov.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return Buffer.from(out);
}

// ---------- per-image encode: try candidates, keep smallest ----------
const FILTER_MODES = [0, 4, 2, 'entropy'];
const SPLITS = [0, 60, 120, 240];

async function encodeImage(rgba, w, h) {
  let best = null, bestRaw = null, bestStride = 0, bestSplit = 0, bestS = null;
  const palOrders = ['first', 'freq'];
  for (const po of palOrders) {
    const s = buildSamples(rgba, w, h, po);
    if (s.colourType !== 3 && po !== 'first') continue;
    const stride = w * s.bpp;
    for (const mode of FILTER_MODES) {
      const raw = filterAll(s.samples, w, h, s.bpp, mode);
      for (const sp of SPLITS) {
        const idat = await deflateSplit(raw, stride + 1, sp);
        const png = assemblePng(w, h, s.colourType, s.palette, s.trns, idat);
        if (!best || png.length < best.length) {
          best = png; bestRaw = raw; bestStride = stride; bestSplit = sp; bestS = s;
        }
      }
    }
  }
  // Post-pass: Z_FILTERED sometimes beats the default strategy on rich-colour
  // images; keep it only when it is actually smaller.
  try {
    const idat = await deflateSplit(bestRaw, bestStride + 1, bestSplit, constants.Z_FILTERED);
    const png = assemblePng(w, h, bestS.colourType, bestS.palette, bestS.trns, idat);
    if (png.length < best.length) best = png;
  } catch { /* keep the default-strategy winner */ }
  return best;
}

async function main() {
  for (const id of IDS) {
    const inPath = join(INPUT_DIR, id, 'image.png');
    const outDir = join(OUTPUT_DIR, id);
    mkdirSync(outDir, { recursive: true });
    const outPath = join(outDir, 'image.png');
    if (!existsSync(inPath)) continue;
    const input = readFileSync(inPath);
    try {
      const { w, h, rgba } = decodePng(input);
      const png = await encodeImage(rgba, w, h);
      if (png && png.length <= 4194304) {
        writeFileSync(outPath, png);
        continue;
      }
    } catch {
      // fall through to the copy fallback
    }
    writeFileSync(outPath, input);
  }
}

await main();
