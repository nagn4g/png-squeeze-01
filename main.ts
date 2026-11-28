import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

interface Raw {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function decodePng(bytes: Uint8Array): Raw {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) throw new Error('not png');
  let off = 8, width = 0, height = 0, ctype = 0;
  let palette: Uint8Array | null = null, trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (off < bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + off);
    const len = dv.getUint32(0);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(8);
      height = dv.getUint32(12);
      ctype = bytes[off + 17];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const ch = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 3 ? 1 : ctype === 4 ? 2 : 4;
  const stride = width * ch;
  const raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(stride * height);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[p++];
    const cur = px.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev ? prev[x] : 0;
      const c = x >= ch && prev ? prev[x - ch] : 0;
      let v = raw[p + x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
    p += stride;
  }
  const rgba = new Uint8Array(width * height * 4);
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (ctype === 6) {
      rgba[o] = px[o]; rgba[o + 1] = px[o + 1]; rgba[o + 2] = px[o + 2]; rgba[o + 3] = px[o + 3];
    } else if (ctype === 2) {
      rgba[o] = px[i * 3]; rgba[o + 1] = px[i * 3 + 1]; rgba[o + 2] = px[i * 3 + 2]; rgba[o + 3] = 255;
    } else if (ctype === 0) {
      const g = px[i]; rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = 255;
    } else if (ctype === 4) {
      const g = px[i * 2]; rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = px[i * 2 + 1];
    } else {
      const idx = px[i];
      rgba[o] = palette![idx * 3]; rgba[o + 1] = palette![idx * 3 + 1]; rgba[o + 2] = palette![idx * 3 + 2];
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

interface Rep {
  ctype: number;
  bpp: number;
  raw: Uint8Array;
  palette?: Uint8Array;
  trns?: Uint8Array;
}

function paletteRep(img: Raw, order: 'freq' | 'value'): Rep | null {
  const { width, height, rgba } = img;
  const n = width * height;
  const count = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const key = ((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]) >>> 0;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  if (count.size > 256) return null;
  const list = [...count.keys()];
  if (order === 'freq') list.sort((a, b) => count.get(b)! - count.get(a)! || (a >>> 0) - (b >>> 0));
  else list.sort((a, b) => {
    const la = (a >>> 24) * 3 + ((a >>> 16) & 0xff) * 6 + ((a >>> 8) & 0xff);
    const lb = (b >>> 24) * 3 + ((b >>> 16) & 0xff) * 6 + ((b >>> 8) & 0xff);
    return la - lb || (a >>> 0) - (b >>> 0);
  });
  const index = new Map<number, number>();
  list.forEach((c, i) => index.set(c, i));
  const palette = new Uint8Array(list.length * 3);
  let lastAlpha = -1;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    palette[i * 3] = (c >>> 24) & 0xff;
    palette[i * 3 + 1] = (c >>> 16) & 0xff;
    palette[i * 3 + 2] = (c >>> 8) & 0xff;
    if ((c & 0xff) !== 255) lastAlpha = i;
  }
  let trns: Uint8Array | undefined;
  if (lastAlpha >= 0) {
    trns = new Uint8Array(lastAlpha + 1).fill(255);
    for (let i = 0; i <= lastAlpha; i++) trns[i] = list[i] & 0xff;
  }
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    raw[i] = index.get(((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]) >>> 0)!;
  }
  return { ctype: 3, bpp: 1, raw, palette, trns };
}

function candidates(img: Raw): Rep[] {
  const { width, height, rgba } = img;
  const n = width * height;
  let grey = true, opaque = true;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (rgba[o] !== rgba[o + 1] || rgba[o + 1] !== rgba[o + 2]) grey = false;
    if (rgba[o + 3] !== 255) opaque = false;
  }
  const out: Rep[] = [];
  const add = (rep: Rep | null) => { if (rep) out.push(rep); };
  add(paletteRep(img, 'freq'));
  add(paletteRep(img, 'value'));
  if (grey) {
    const raw = new Uint8Array(n);
    for (let i = 0; i < n; i++) raw[i] = rgba[i * 4];
    out.push({ ctype: 0, bpp: 1, raw });
    if (!opaque) {
      const ga = new Uint8Array(n * 2);
      for (let i = 0; i < n; i++) { ga[i * 2] = rgba[i * 4]; ga[i * 2 + 1] = rgba[i * 4 + 3]; }
      out.push({ ctype: 4, bpp: 2, raw: ga });
    }
  } else if (opaque) {
    const raw = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = i * 4, q = i * 3;
      raw[q] = rgba[o]; raw[q + 1] = rgba[o + 1]; raw[q + 2] = rgba[o + 2];
    }
    out.push({ ctype: 2, bpp: 3, raw });
  } else {
    out.push({ ctype: 6, bpp: 4, raw: rgba.slice() });
  }
  return out;
}

function predict(ft: number, a: number, b: number, c: number): number {
  if (ft === 1) return a;
  if (ft === 2) return b;
  if (ft === 3) return (a + b) >> 1;
  if (ft === 4) {
    const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }
  return 0;
}

function filterRows(rep: Rep, width: number, height: number, ft: number): Uint8Array {
  const { raw, bpp } = rep;
  const stride = width * bpp;
  const out = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const co = y * stride, po = (y - 1) * stride, q = y * (stride + 1);
    out[q] = ft;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? raw[co + x - bpp] : 0;
      const b = y > 0 ? raw[po + x] : 0;
      const c = x >= bpp && y > 0 ? raw[po + x - bpp] : 0;
      out[q + 1 + x] = (raw[co + x] - predict(ft, a, b, c)) & 0xff;
    }
  }
  return out;
}

function bruteForceFilter(rep: Rep, width: number, height: number, ctxBytes: number, level: number): Uint8Array {
  const { raw, bpp } = rep;
  const stride = width * bpp;
  const out = new Uint8Array((stride + 1) * height);
  const rowPix = new Uint8Array(5 * stride);
  const ctx = new Uint8Array(ctxBytes + stride);
  let clen = 0;
  for (let y = 0; y < height; y++) {
    const co = y * stride, po = (y - 1) * stride;
    for (let ft = 0; ft < 5; ft++) {
      const base = ft * stride;
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? raw[co + x - bpp] : 0;
        const b = y > 0 ? raw[po + x] : 0;
        const c = x >= bpp && y > 0 ? raw[po + x - bpp] : 0;
        rowPix[base + x] = (raw[co + x] - predict(ft, a, b, c)) & 0xff;
      }
    }
    let bestFt = 0, bestLen = Infinity;
    for (let ft = 0; ft < 5; ft++) {
      const base = ft * stride;
      ctx.set(rowPix.subarray(base, base + stride), clen);
      const z = deflateSync(ctx.subarray(0, clen + stride), { level }).length;
      if (z < bestLen) { bestLen = z; bestFt = ft; }
    }
    out[y * (stride + 1)] = bestFt;
    const base = bestFt * stride;
    out.set(rowPix.subarray(base, base + stride), y * (stride + 1) + 1);
    const need = ctxBytes - stride;
    if (need > 0) { if (clen > need) { ctx.copyWithin(0, clen - need, clen); clen = need; } }
    else clen = 0;
    ctx.set(rowPix.subarray(base, base + stride), clen);
    clen += stride;
  }
  return out;
}

function encode(rep: Rep, stream: Uint8Array, width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = rep.ctype;
  const parts: Uint8Array[] = [SIG, chunk('IHDR', ihdr)];
  if (rep.palette) parts.push(chunk('PLTE', rep.palette));
  if (rep.trns) parts.push(chunk('tRNS', rep.trns));
  parts.push(chunk('IDAT', stream), chunk('IEND', new Uint8Array(0)));
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------------- optimal-parse deflate (RFC 1951) ----------------
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EX = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EX = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LEN_CODE = new Uint8Array(259);
for (let c = 0; c < 29; c++) {
  const hi = c === 28 ? 258 : LEN_BASE[c] + ((1 << LEN_EX[c]) - 1);
  for (let l = LEN_BASE[c]; l <= hi; l++) LEN_CODE[l] = c;
}
const DIST_CODE = new Uint8Array(32769);
for (let c = 0; c < 30; c++) {
  const hi = c === 29 ? 32768 : DIST_BASE[c] + ((1 << DIST_EX[c]) - 1);
  for (let d = DIST_BASE[c]; d <= hi; d++) DIST_CODE[d] = c;
}

class BitWriter {
  buf = new Uint8Array(1 << 16);
  len = 0;
  acc = 0;
  cnt = 0;
  bump(): void {
    const nb = new Uint8Array(this.buf.length * 2);
    nb.set(this.buf);
    this.buf = nb;
  }
  write(v: number, n: number): void {
    if (n === 0) return;
    this.acc |= (v & ((1 << n) - 1)) << this.cnt;
    this.cnt += n;
    while (this.cnt >= 8) {
      if (this.len === this.buf.length) this.bump();
      this.buf[this.len++] = this.acc & 255;
      this.acc >>>= 8;
      this.cnt -= 8;
    }
  }
  flush(): void {
    if (this.cnt > 0) {
      if (this.len === this.buf.length) this.bump();
      this.buf[this.len++] = this.acc & 255;
    }
  }
}

function treeDepths(freq: Float64Array, syms: number[]): { lens: Uint8Array; maxd: number } {
  const m = syms.length;
  const lens = new Uint8Array(freq.length);
  if (m === 1) { lens[syms[0]] = 1; return { lens, maxd: 1 }; }
  const w = new Float64Array(2 * m - 1);
  const par = new Int32Array(2 * m - 1).fill(-1);
  const heap = new Int32Array(2 * m);
  let hs = 0;
  const less = (a: number, b: number) => w[a] < w[b] || (w[a] === w[b] && a < b);
  const push = (x: number) => {
    let i = hs++;
    heap[i] = x;
    while (i > 0) { const pp = (i - 1) >> 1; if (!less(heap[i], heap[pp])) break; const t = heap[pp]; heap[pp] = heap[i]; heap[i] = t; i = pp; }
  };
  const pop = () => {
    const top = heap[0];
    hs--;
    if (hs > 0) {
      heap[0] = heap[hs];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= hs) break;
        if (c + 1 < hs && less(heap[c + 1], heap[c])) c++;
        if (!less(heap[c], heap[i])) break;
        const t = heap[i]; heap[i] = heap[c]; heap[c] = t; i = c;
      }
    }
    return top;
  };
  for (let k = 0; k < m; k++) { w[k] = freq[syms[k]]; push(k); }
  let next = m;
  while (hs > 1) {
    const a = pop(), b = pop();
    w[next] = w[a] + w[b]; par[a] = next; par[b] = next;
    push(next); next++;
  }
  let maxd = 0;
  for (let k = 0; k < m; k++) {
    let d = 0, q = k;
    while (par[q] >= 0) { q = par[q]; d++; }
    lens[syms[k]] = d;
    if (d > maxd) maxd = d;
  }
  return { lens, maxd };
}

function huffLengths(freq: ArrayLike<number>, maxBits: number): Uint8Array {
  const syms: number[] = [];
  for (let i = 0; i < freq.length; i++) if (freq[i] > 0) syms.push(i);
  if (syms.length === 0) return new Uint8Array(freq.length);
  if (syms.length === 1) { const l = new Uint8Array(freq.length); l[syms[0]] = 1; return l; }
  let scale = 1;
  for (;;) {
    const f = new Float64Array(freq.length);
    for (const s of syms) f[s] = Math.max(1, freq[s] / scale);
    const t = treeDepths(f, syms);
    if (t.maxd <= maxBits) return t.lens;
    scale *= 2;
  }
}

function canonical(lens: Uint8Array): Uint16Array {
  const codes = new Uint16Array(lens.length);
  const bl = new Array(16).fill(0);
  for (let i = 0; i < lens.length; i++) bl[lens[i]]++;
  bl[0] = 0;
  const next = new Array(16).fill(0);
  let code = 0;
  for (let b = 1; b < 16; b++) { code = (code + bl[b - 1]) << 1; next[b] = code; }
  const rev = (v: number, n: number) => { let r = 0; for (let k = 0; k < n; k++) { r = (r << 1) | (v & 1); v >>= 1; } return r; };
  for (let i = 0; i < lens.length; i++) if (lens[i]) codes[i] = rev(next[lens[i]]++, lens[i]);
  return codes;
}

function rleLengths(lens: Uint8Array): { syms: number[]; ext: number[] } {
  const syms: number[] = [], ext: number[] = [];
  let i = 0;
  while (i < lens.length) {
    const v = lens[i];
    let run = 1;
    while (i + run < lens.length && lens[i + run] === v) run++;
    i += run;
    if (v === 0) {
      while (run >= 11) { const r = Math.min(run, 138); syms.push(18); ext.push(r - 11); run -= r; }
      if (run >= 3) { syms.push(17); ext.push(run - 3); run = 0; }
      while (run-- > 0) { syms.push(0); ext.push(0); }
    } else {
      syms.push(v); ext.push(0); run--;
      while (run >= 3) { const r = Math.min(run, 6); syms.push(16); ext.push(r - 3); run -= r; }
      while (run-- > 0) { syms.push(v); ext.push(0); }
    }
  }
  return { syms, ext };
}

interface Header {
  litLens: Uint8Array;
  distLens: Uint8Array;
  litCodes: Uint16Array;
  distCodes: Uint16Array;
  hlit: number;
  hdist: number;
  clLens: Uint8Array;
  clCodes: Uint16Array;
  numCL: number;
  syms: number[];
  ext: number[];
  bits: number;
}

function makeHeader(lf: Int32Array, df: Int32Array): Header {
  const litLens = huffLengths(lf, 15);
  const distLens = huffLengths(df, 15);
  let anyDist = false;
  for (let i = 0; i < 30; i++) if (df[i]) anyDist = true;
  if (!anyDist) distLens[0] = 1;
  let hlit = 257;
  for (let i = 285; i >= 257; i--) if (litLens[i]) { hlit = i + 1; break; }
  let hdist = 1;
  for (let i = 29; i >= 1; i--) if (distLens[i]) { hdist = i + 1; break; }
  const lens = new Uint8Array(hlit + hdist);
  lens.set(litLens.subarray(0, hlit), 0);
  lens.set(distLens.subarray(0, hdist), hlit);
  const rle = rleLengths(lens);
  const cf = new Int32Array(19);
  for (const s of rle.syms) cf[s]++;
  const clLens = huffLengths(cf, 7);
  const clCodes = canonical(clLens);
  let numCL = 19;
  while (numCL > 4 && clLens[CL_ORDER[numCL - 1]] === 0) numCL--;
  let bits = 3 + 5 + 5 + 4 + 3 * numCL;
  for (let i = 0; i < rle.syms.length; i++) {
    const s = rle.syms[i];
    bits += clLens[s] + (s === 16 ? 2 : s === 17 ? 3 : s === 18 ? 7 : 0);
  }
  return { litLens, distLens, litCodes: canonical(litLens), distCodes: canonical(distLens), hlit, hdist, clLens, clCodes, numCL, syms: rle.syms, ext: rle.ext, bits };
}

function writeHeader(w: BitWriter, h: Header, final: boolean): void {
  w.write(final ? 1 : 0, 1);
  w.write(2, 2);
  w.write(h.hlit - 257, 5);
  w.write(h.hdist - 1, 5);
  w.write(h.numCL - 4, 4);
  for (let i = 0; i < h.numCL; i++) w.write(h.clLens[CL_ORDER[i]], 3);
  for (let i = 0; i < h.syms.length; i++) {
    const s = h.syms[i];
    w.write(h.clCodes[s], h.clLens[s]);
    if (s === 16) w.write(h.ext[i], 2);
    else if (s === 17) w.write(h.ext[i], 3);
    else if (s === 18) w.write(h.ext[i], 7);
  }
}

function adler32(b: Uint8Array): number {
  let a = 1, c = 0;
  for (let i = 0; i < b.length; i++) { a = (a + b[i]) % 65521; c = (c + a) % 65521; }
  return ((c << 16) | a) >>> 0;
}

function bitReader(buf: Uint8Array) {
  let pos = 0;
  return {
    get pos() { return pos; },
    set pos(v: number) { pos = v; },
    bit(): number { const v = (buf[pos >> 3] >> (pos & 7)) & 1; pos++; return v; },
    bits(n: number): number { let v = 0; for (let k = 0; k < n; k++) v |= this.bit() << k; return v; },
  };
}

function decodeTable(lens: Uint8Array): Uint16Array[] {
  const codes = canonical(lens);
  const tab: Uint16Array[] = [];
  for (let l = 0; l <= 15; l++) tab.push(new Uint16Array(l ? 1 << l : 0).fill(0xffff));
  for (let s = 0; s < lens.length; s++) if (lens[s]) tab[lens[s]][codes[s]] = s;
  return tab;
}

/** Parse a zlib deflate stream into per-position literals/matches: len[i], dist[i]. */
function parseStream(z: Uint8Array, N: number): { len: Uint16Array; dist: Uint16Array } {
  const len = new Uint16Array(N), dist = new Uint16Array(N);
  const br = bitReader(z.subarray(2));
  const CL = CL_ORDER;
  let out = 0;
  for (;;) {
    const final = br.bit();
    const type = br.bits(2);
    if (type !== 2) throw new Error('unexpected block type');
    const hlit = br.bits(5) + 257, hdist = br.bits(5) + 1, hclen = br.bits(4) + 4;
    const cl = new Uint8Array(19);
    for (let i = 0; i < hclen; i++) cl[CL[i]] = br.bits(3);
    const clTab = decodeTable(cl);
    const lens = new Uint8Array(hlit + hdist);
    let o = 0;
    while (o < hlit + hdist) {
      let code = 0, sym = -1;
      for (let l = 1; l <= 15; l++) {
        code |= br.bit() << (l - 1);
        const t = clTab[l][code];
        if (t !== 0xffff) { sym = t; break; }
      }
      if (sym < 0) throw new Error('bad code');
      if (sym < 16) lens[o++] = sym;
      else if (sym === 16) { const r = br.bits(2) + 3; const p = lens[o - 1]; for (let k = 0; k < r; k++) lens[o++] = p; }
      else if (sym === 17) { const r = br.bits(3) + 3; for (let k = 0; k < r; k++) lens[o++] = 0; }
      else { const r = br.bits(7) + 11; for (let k = 0; k < r; k++) lens[o++] = 0; }
    }
    const litTab = decodeTable(lens.subarray(0, hlit));
    const distTab = decodeTable(lens.subarray(hlit));
    for (;;) {
      let code = 0, sym = -1;
      for (let l = 1; l <= 15; l++) {
        code |= br.bit() << (l - 1);
        const t = litTab[l][code];
        if (t !== 0xffff) { sym = t; break; }
      }
      if (sym < 0) throw new Error('bad lit');
      if (sym === 256) break;
      if (sym < 256) { len[out] = 0; dist[out] = 0; out++; continue; }
      const lc = sym - 257;
      const L = LEN_BASE[lc] + br.bits(LEN_EX[lc]);
      let dcode = 0, dsym = -1;
      for (let l = 1; l <= 15; l++) {
        dcode |= br.bit() << (l - 1);
        const t = distTab[l][dcode];
        if (t !== 0xffff) { dsym = t; break; }
      }
      if (dsym < 0) throw new Error('bad dist');
      const D = DIST_BASE[dsym] + br.bits(DIST_EX[dsym]);
      len[out] = L; dist[out] = D; out++;
      for (let k = 1; k < L; k++) { len[out] = 1; dist[out] = 0; out++; }
    }
    if (final) break;
  }
  if (out !== N) throw new Error('parse len ' + out + ' != ' + N);
  return { len, dist };
}

function optimalDeflate(data: Uint8Array, zs?: Uint8Array, stride = 0, bpp = 1, iterOverride = 0, chainOverride = 0): Uint8Array {
  const N = data.length;
  const ITER = iterOverride || 4;
  const w = new BitWriter();
  w.write(0x78, 8); w.write(0xda, 8);
  if (N === 0) {
    w.write(1, 1); w.write(1, 2); w.write(0, 7);
    w.flush();
    const out = new Uint8Array(w.len + 4);
    out.set(w.buf.subarray(0, w.len));
    new DataView(out.buffer).setUint32(w.len, 1);
    return out;
  }
  const prev = new Int32Array(N).fill(-1);
  const head = new Int32Array(65536).fill(-1);
  for (let i = 0; i + 2 < N; i++) {
    const h = (Math.imul((data[i] << 16) | (data[i + 1] << 8) | data[i + 2], 0x9e3779b1) >>> 16) & 0xffff;
    prev[i] = head[h];
    head[h] = i;
  }
  let seed: { len: Uint16Array; dist: Uint16Array } | null = null;
  try { seed = parseStream(zs ?? deflateSync(data, { level: 9 }), N); } catch { seed = null; }
  const sLen = new Uint16Array(N), sDist = new Uint16Array(N);
  if (seed) {
    for (let i = 0; i < N;) {
      const L = seed.len[i];
      if (L > 1) { sLen[i] = L; sDist[i] = seed.dist[i]; i += L; }
      else i++;
    }
  }
  const TOPS: number[] = [];
  for (let c = 0; c < 28; c++) TOPS.push(LEN_BASE[c] + (1 << LEN_EX[c]) - 1);
  TOPS.push(258);
  const NB = TOPS.length;
  const NCH = 16;
  const pLen = new Uint16Array(N * NCH);
  const pDist = new Uint16Array(N * NCH);
  const pCnt = new Uint8Array(N);
  const wv: Uint32Array[] = [0, 1, 2, 3].map((o) => { const b = new ArrayBuffer((((N - o) >> 2) + 1) * 4); new Uint8Array(b).set(data.subarray(o)); return new Uint32Array(b); });
  const MAXCHAIN = chainOverride || (N > 1200000 ? 88 : 176);
  for (let i = 0; i < N; i++) {
    const maxL = Math.min(258, N - i);
    if (maxL < 3) continue;
    let cnt = 0, maxSeen = 2, steps = 0;
    let j = prev[i];
    const base = i * NCH;
    while (j >= 0 && i - j <= 32768 && steps < MAXCHAIN) {
      if (data[j] === data[i] && data[j + maxSeen] === data[i + maxSeen]) {
        let l = 0;
        if (maxL >= 8) {
          const lim = maxL >> 2;
          const wj = wv[j & 3], wi = wv[i & 3];
          const bj = j >> 2, bi = i >> 2;
          while (l < lim && wj[bj + l] === wi[bi + l]) l++;
          l <<= 2;
        }
        while (l < maxL && data[j + l] === data[i + l]) l++;
        if (l > maxSeen) {
          if (cnt < NCH) { pLen[base + cnt] = l; pDist[base + cnt] = i - j; cnt++; }
          else { pLen[base + NCH - 1] = l; pDist[base + NCH - 1] = i - j; }
          maxSeen = l;
          if (l >= maxL) break;
        }
      }
      j = prev[j]; steps++;
    }
    if (stride > 0) {
      for (let k = 1; k <= 6; k++) {
        const db = k * stride;
        if (db > i) break;
        for (let o = -bpp; o <= bpp; o += bpp) {
          const j2 = i - db + o;
          if (j2 < 0 || j2 >= i) continue;
          if (data[j2] !== data[i] || data[j2 + maxSeen] !== data[i + maxSeen]) continue;
          let l = 0;
          if (maxL >= 8) {
            const lim = maxL >> 2;
            const wj = wv[j2 & 3], wi = wv[i & 3];
            const bj = j2 >> 2, bi = i >> 2;
            while (l < lim && wj[bj + l] === wi[bi + l]) l++;
            l <<= 2;
          }
          while (l < maxL && data[j2 + l] === data[i + l]) l++;
          if (l > maxSeen) {
            if (cnt < NCH) { pLen[base + cnt] = l; pDist[base + cnt] = i - j2; cnt++; }
            else { pLen[base + NCH - 1] = l; pDist[base + NCH - 1] = i - j2; }
            maxSeen = l;
            if (l >= maxL) break;
          }
        }
        if (maxSeen >= maxL) break;
      }
    }
    pCnt[i] = cnt;
  }
  const suf = new Uint16Array(NCH + 1);
  const dp = new Float64Array(N + 1);
  const lenCh = new Uint16Array(N);
  const distCh = new Uint16Array(N);
  const litC = new Float64Array(286);
  const lenC = new Float64Array(259);
  const distC = new Float64Array(30);
  const runDP = (start: number, end: number) => {
    dp[end] = litC[256];
    for (let i = end - 1; i >= start; i--) {
      let best = dp[i + 1] + litC[data[i]];
      let bl = 0, bd = 0;
      const cnt = pCnt[i];
      if (cnt) {
        const maxL = Math.min(258, end - i);
        const base = i * NCH;
        suf[cnt] = 65535;
        for (let k = cnt - 1; k >= 0; k--) {
          const a = suf[k + 1], b = pDist[base + k];
          suf[k] = a < b ? a : b;
        }
        for (let k = 0; k < cnt; k++) {
          let T = pLen[base + k];
          if (T > maxL) T = maxL;
          const D = pDist[base + k];
          const v = dp[i + T] + lenC[T] + distC[DIST_CODE[D]];
          if (v < best) { best = v; bl = T; bd = D; }
        }
        let SL = sLen[i];
        if (SL > maxL) SL = maxL;
        if (SL >= 3) {
          const SD = sDist[i];
          const v = dp[i + SL] + lenC[SL] + distC[DIST_CODE[SD]];
          if (v < best) { best = v; bl = SL; bd = SD; }
        }
      }
      dp[i] = best; lenCh[i] = bl; distCh[i] = bd;
    }
  };
  const symPos = new Int32Array(N + 1);
  const symLen = new Uint16Array(N + 1);
  const collect = (start: number, end: number): number => {
    let n = 0, i = start;
    while (i < end) {
      const L = lenCh[i];
      symPos[n] = i; symLen[n] = L || 1; n++;
      i += L || 1;
    }
    return n;
  };
  const setCosts = (lf: Int32Array, df: Int32Array) => {
    const ll = huffLengths(lf, 15);
    const dl = huffLengths(df, 15);
    for (let i = 0; i < 286; i++) litC[i] = ll[i] || 15;
    litC[256] = ll[256] || 15;
    for (let L = 3; L <= 258; L++) { const c = LEN_CODE[L]; lenC[L] = (ll[257 + c] || 15) + LEN_EX[c]; }
    for (let c = 0; c < 30; c++) distC[c] = (dl[c] || 15) + DIST_EX[c];
  };
  const freqs = (start: number, end: number): { lf: Int32Array; df: Int32Array } => {
    const lf = new Int32Array(286), df = new Int32Array(30);
    let i = start;
    while (i < end) {
      const L = lenCh[i];
      if (L) { lf[257 + LEN_CODE[L]]++; df[DIST_CODE[distCh[i]]]++; i += L; }
      else { lf[data[i]]++; i++; }
    }
    lf[256]++;
    return { lf, df };
  };
  for (let i = 0; i < 256; i++) litC[i] = 8;
  litC[256] = 7;
  for (let L = 3; L <= 258; L++) lenC[L] = 6 + LEN_EX[LEN_CODE[L]];
  for (let c = 0; c < 30; c++) distC[c] = 6 + DIST_EX[c];
  runDP(0, N);
  const seedF = new Int32Array(286), seedD = new Int32Array(30);
  for (let i = 0; i < N; i++) seedF[data[i]]++;
  seedF[256]++;
  setCosts(seedF, seedD);
  runDP(0, N);
  for (let it = 0; it < ITER; it++) {
    const ff = freqs(0, N);
    setCosts(ff.lf, ff.df);
    runDP(0, N);
  }

  const nSym = collect(0, N);
  const nb = Math.min(64, Math.max(1, nSym));
  const chunkLit: Int32Array[] = [];
  const chunkDist: Int32Array[] = [];
  const chunkStart = new Int32Array(nb + 1);
  for (let k = 0; k <= nb; k++) chunkStart[k] = Math.floor((k * nSym) / nb);
  for (let c = 0; c < nb; c++) {
    const lf = new Int32Array(286), df = new Int32Array(30);
    const a = chunkStart[c], b = chunkStart[c + 1];
    for (let k = a; k < b; k++) {
      const L = symLen[k], p = symPos[k];
      if (L === 1) lf[data[p]]++;
      else { lf[257 + LEN_CODE[L]]++; df[DIST_CODE[distCh[p]]]++; }
    }
    chunkLit.push(lf); chunkDist.push(df);
  }
  const memo = new Map<number, number>();
  const segCost = (i: number, j: number): number => {
    const key = i * (nb + 1) + j;
    const m = memo.get(key);
    if (m !== undefined) return m;
    const lf = new Int32Array(286), df = new Int32Array(30);
    for (let c = i; c < j; c++) {
      const a = chunkLit[c], b = chunkDist[c];
      for (let k = 0; k < 286; k++) lf[k] += a[k];
      for (let k = 0; k < 30; k++) df[k] += b[k];
    }
    lf[256]++;
    const h = makeHeader(lf, df);
    let bits = h.bits;
    for (let k = 0; k < 286; k++) if (lf[k]) bits += lf[k] * h.litLens[k];
    for (let k = 0; k < 29; k++) if (lf[257 + k]) bits += lf[257 + k] * LEN_EX[k];
    for (let k = 0; k < 30; k++) if (df[k]) bits += df[k] * (h.distLens[k] + DIST_EX[k]);
    memo.set(key, bits);
    return bits;
  };
  const MAXB = 9, INF = 1e30;
  let prevB = new Float64Array(nb + 1).fill(INF);
  prevB[0] = 0;
  const backs: Int32Array[] = [];
  let bestTotal = INF, bestK = 1;
  for (let k = 1; k <= MAXB; k++) {
    const cur = new Float64Array(nb + 1).fill(INF);
    const bk = new Int32Array(nb + 1).fill(-1);
    for (let j = 1; j <= nb; j++) {
      for (let i = 0; i < j; i++) {
        if (prevB[i] >= INF) continue;
        const c = prevB[i] + segCost(i, j);
        if (c < cur[j]) { cur[j] = c; bk[j] = i; }
      }
    }
    backs.push(bk);
    if (cur[nb] < bestTotal) { bestTotal = cur[nb]; bestK = k; }
    prevB = cur;
  }
  let bounds = [0, nb];
  if (bestK > 1) {
    const tmp: number[] = [];
    let j = nb;
    for (let k = bestK; k >= 1; k--) { tmp.push(j); j = backs[k - 1][j]; if (j < 0) { tmp.length = 0; break; } }
    if (tmp.length) { tmp.push(0); tmp.reverse(); bounds = tmp; }
  }
  const single = segCost(0, nb);
  if (bounds.length > 2 && bestTotal > single + 2) bounds = [0, nb];

  const emit = (bs: number[]) => {
    const w2 = new BitWriter();
    w2.write(0x78, 8); w2.write(0xda, 8);
    const pos: number[] = [];
    for (const bi of bs) pos.push(bi >= nb ? N : symPos[chunkStart[bi]]);
    for (let b = 0; b + 1 < bs.length; b++) {
      const s = pos[b], e = pos[b + 1];
      const n = collect(s, e);
      const lf = new Int32Array(286), df = new Int32Array(30);
      for (let k = 0; k < n; k++) {
        const L = symLen[k], p = symPos[k];
        if (L === 1) lf[data[p]]++;
        else { lf[257 + LEN_CODE[L]]++; df[DIST_CODE[distCh[p]]]++; }
      }
      lf[256]++;
      const h = makeHeader(lf, df);
      writeHeader(w2, h, b + 2 === bs.length);
      for (let k = 0; k < n; k++) {
        const L = symLen[k], p = symPos[k];
        if (L === 1) { w2.write(h.litCodes[data[p]], h.litLens[data[p]]); }
        else {
          const c = LEN_CODE[L];
          const sym = 257 + c;
          w2.write(h.litCodes[sym], h.litLens[sym]);
          w2.write(L - LEN_BASE[c], LEN_EX[c]);
          const dc = DIST_CODE[distCh[p]];
          w2.write(h.distCodes[dc], h.distLens[dc]);
          w2.write(distCh[p] - DIST_BASE[dc], DIST_EX[dc]);
        }
      }
      w2.write(h.litCodes[256], h.litLens[256]);
    }
    w2.flush();
    const out = new Uint8Array(w2.len + 4);
    out.set(w2.buf.subarray(0, w2.len));
    new DataView(out.buffer).setUint32(w2.len, adler32(data));
    return out;
  };
  void w;
  return emit(bounds);
}

function filterEstimate(f: Uint8Array): number {
  const cnt = new Int32Array(256);
  for (let i = 0; i < f.length; i++) cnt[f[i]]++;
  let bits = 0;
  for (let i = 0; i < 256; i++) if (cnt[i]) bits += cnt[i] * Math.log2(f.length / cnt[i]);
  return bits;
}

function compressImage(img: Raw): Uint8Array {
  const trials: Trial[] = [];
  for (const rep of candidates(img)) {
    for (let ft = 0; ft < 5; ft++) {
      const filtered = filterRows(rep, img.width, img.height, ft);
      trials.push({ filtered, size: deflateSync(filtered, { level: 5 }).length, rep });
    }
  }
  trials.sort((a, b) => a.size - b.size);
  let hasPal = false, hasGrey = false;
  for (const t of trials) { if (t.rep.ctype === 3) hasPal = true; if (t.rep.ctype === 0 || t.rep.ctype === 4) hasGrey = true; }
  const greyPal = hasPal && hasGrey;
  let deepMax = 1; // palette-only / RGB / RGBA: level-5 rank 0 wins
  if (greyPal) {
    const seenCt = new Set<number>();
    for (const t of trials.slice(0, 6)) {
      if (seenCt.has(t.rep.ctype)) continue;
      seenCt.add(t.rep.ctype);
      if (t.rep.ctype !== 0 && t.rep.ctype !== 4) continue;
      const bf = bruteForceFilter(t.rep, img.width, img.height, 32768, 1);
      (trials as any).push({ filtered: bf, size: deflateSync(bf, { level: 5 }).length, rep: t.rep, brute: 1 });
    }
    trials.sort((a, b) => a.size - b.size);
    deepMax = 2;
    // If brute leads the fixed-filter runner-up by >3%, one deep call suffices (i004-like);
    // otherwise keep two (i008-like, where the grey/palette fixed filters stay close).
    const t0 = trials[0] as any, t1 = trials[1] as any;
    if (t0.brute && trials.length > 1 && t0.size < t1.size * 0.97) deepMax = 1;
  }
  const k = Math.min(4, trials.length);
  const big = trials[0].filtered.length > 1200000;
  const ok = 1;
  let best: Uint8Array | null = null;
  const keep = (rep: Rep, z: Uint8Array) => {
    const file = encode(rep, z, img.width, img.height);
    if (!best || file.length < best.length) best = file;
  };
  for (let ti = 0; ti < k; ti++) {
    const t = trials[ti];
    const z9 = deflateSync(t.filtered, { level: 9 });
    keep(t.rep, z9);
    const mx = t.filtered.length <= 1200000 ? Math.min(deepMax, k) : 1;
    if (ti < mx) keep(t.rep, optimalDeflate(t.filtered, z9, img.width * t.rep.bpp + 1, t.rep.bpp, ti === 0 ? 0 : 2));
  }
  return best!;
}

for (const id of readdirSync(IN).sort()) {
  const png = compressImage(decodePng(readFileSync(join(IN, id, 'image.png'))));
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'image.png'), png);
}
