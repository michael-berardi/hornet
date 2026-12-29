/**
 * Real ISO/IEC 18004 QR Code encoder (Byte mode, Versions 1-10 auto-select,
 * Error Correction levels L and M, GF(256) Reed-Solomon ECC, finder/alignment/
 * timing/format/version patterns, and 8-mask penalty optimization).
 */

export type QrEcLevel = "L" | "M";

export interface QrMatrix {
  version: number;
  size: number;
  ecLevel: QrEcLevel;
  mask: number;
  modules: boolean[][];
}

// [ecCodewordsPerBlock, group1Blocks, group1DataCW, group2Blocks, group2DataCW]
type VersionSpec = readonly [number, number, number, number, number];

const EC_SPECS: Record<QrEcLevel, readonly VersionSpec[]> = {
  L: [
    [7, 1, 19, 0, 0],     // V1  (26)
    [10, 1, 34, 0, 0],    // V2  (44)
    [15, 1, 55, 0, 0],    // V3  (70)
    [20, 1, 80, 0, 0],    // V4  (100)
    [26, 1, 108, 0, 0],   // V5  (134)
    [18, 2, 68, 0, 0],    // V6  (172)
    [20, 2, 78, 0, 0],    // V7  (196)
    [24, 2, 97, 0, 0],    // V8  (242)
    [30, 2, 116, 0, 0],   // V9  (292)
    [18, 2, 68, 2, 69]    // V10 (346)
  ],
  M: [
    [10, 1, 16, 0, 0],    // V1  (26)
    [16, 1, 28, 0, 0],    // V2  (44)
    [26, 1, 44, 0, 0],    // V3  (70)
    [18, 2, 32, 0, 0],    // V4  (100)
    [24, 2, 43, 0, 0],    // V5  (134)
    [16, 4, 27, 0, 0],    // V6  (172)
    [18, 4, 31, 0, 0],    // V7  (196)
    [22, 2, 38, 2, 39],   // V8  (242)
    [22, 3, 36, 2, 37],   // V9  (292)
    [26, 4, 43, 1, 44]    // V10 (346)
  ]
};

const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50]
];

const REMAINDER_BITS: readonly number[] = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function bchRemainder(value: number, poly: number, polyBits: number): number {
  let v = value;
  const shift = polyBits - 1;
  for (let bit = 31; bit >= shift; bit--) {
    if ((v >>> bit) & 1) {
      v ^= poly << (bit - shift);
    }
  }
  return v;
}

export function computeFormatBits(ecLevel: QrEcLevel, mask: number): number {
  const ecIndicator = ecLevel === "L" ? 0b01 : 0b00;
  const data = (ecIndicator << 3) | (mask & 0x7);
  const rem = bchRemainder(data << 10, 0x537, 11);
  return ((data << 10) | rem) ^ 0x5412;
}

export function computeVersionBits(version: number): number {
  const rem = bchRemainder(version << 12, 0x1f25, 13);
  return (version << 12) | rem;
}

function utf8Bytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function selectVersion(byteLen: number, ecLevel: QrEcLevel): number {
  const specs = EC_SPECS[ecLevel];
  for (let v = 1; v <= 10; v++) {
    const [, g1, d1, g2, d2] = specs[v - 1];
    const totalDataCodewords = g1 * d1 + g2 * d2;
    const countBits = v <= 9 ? 8 : 16;
    const headerBits = 4 + countBits;
    const neededBits = headerBits + byteLen * 8;
    if (neededBits <= totalDataCodewords * 8) {
      return v;
    }
  }
  throw new Error(`QR payload (${byteLen} bytes) exceeds Version 10 capacity for EC level ${ecLevel}`);
}

function buildCodewords(bytes: Uint8Array, version: number, ecLevel: QrEcLevel): number[] {
  const [ecPerBlock, g1, d1, g2, d2] = EC_SPECS[ecLevel][version - 1];
  const totalDataCW = g1 * d1 + g2 * d2;
  const totalDataBits = totalDataCW * 8;
  const countBits = version <= 9 ? 8 : 16;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator: 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, termLen);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  // Convert to bytes and add pad codewords (0xec, 0x11)
  const dataBytes = new Uint8Array(totalDataCW);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataBytes[byteIdx++] = val;
  }
  let padToggle = 0;
  while (byteIdx < totalDataCW) {
    dataBytes[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  // Split into RS blocks
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < g1; i++) {
    const block = dataBytes.subarray(offset, offset + d1);
    offset += d1;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeRemainder(block, ecPerBlock));
  }
  for (let i = 0; i < g2; i++) {
    const block = dataBytes.subarray(offset, offset + d2);
    offset += d2;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeRemainder(block, ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const out: number[] = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) {
      out.push(block[i]);
    }
  }
  return out;
}

function buildFunctionTemplate(version: number): { modules: boolean[][]; isFunction: boolean[][] } {
  const n = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const isFunction: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + 1-module white separator
  const placeFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = dist !== 2 && dist !== 4;
        setFn(r, c, dark);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    const dark = i % 2 === 0;
    if (!isFunction[6][i]) setFn(6, i, dark);
    if (!isFunction[i][6]) setFn(i, 6, dark);
  }

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version - 1];
  for (const r0 of centers) {
    for (const c0 of centers) {
      // Skip finder overlap
      if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === n - 7) || (r0 === n - 7 && c0 === 6)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(r0 + dr, c0 + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunction[8][i]) setFn(8, i, false);
    if (!isFunction[i][8]) setFn(i, 8, false);
  }
  for (let i = n - 8; i < n; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(4 * version + 9, 8, true);

  // Version information (Versions 7-10)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  return { modules, isFunction };
}

function drawFormatBits(modules: boolean[][], ecLevel: QrEcLevel, mask: number): void {
  const n = modules.length;
  const bits = computeFormatBits(ecLevel, mask);

  // Copy 1: around top-left finder
  for (let i = 0; i <= 5; i++) modules[8][i] = ((bits >>> (14 - i)) & 1) === 1;
  modules[8][7] = ((bits >>> 8) & 1) === 1;
  modules[8][8] = ((bits >>> 7) & 1) === 1;
  modules[7][8] = ((bits >>> 6) & 1) === 1;
  for (let i = 0; i <= 5; i++) modules[5 - i][8] = ((bits >>> (5 - i)) & 1) === 1;

  // Copy 2: bottom-left vertical + top-right horizontal
  for (let i = 0; i <= 6; i++) modules[n - 1 - i][8] = ((bits >>> (14 - i)) & 1) === 1;
  for (let i = 0; i <= 7; i++) modules[8][n - 8 + i] = ((bits >>> (7 - i)) & 1) === 1;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;

  // Rule 1: runs of 5+ same-color modules in rows & columns
  for (let r = 0; r < n; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const isPattern = (arr: boolean[], idx: number): boolean => {
    // 10111010000 or 00001011101
    const p1 =
      arr[idx] && !arr[idx + 1] && arr[idx + 2] && arr[idx + 3] && arr[idx + 4] &&
      !arr[idx + 5] && arr[idx + 6] && !arr[idx + 7] && !arr[idx + 8] && !arr[idx + 9] && !arr[idx + 10];
    const p2 =
      !arr[idx] && !arr[idx + 1] && !arr[idx + 2] && !arr[idx + 3] && arr[idx + 4] &&
      !arr[idx + 5] && arr[idx + 6] && arr[idx + 7] && arr[idx + 8] && !arr[idx + 9] && arr[idx + 10];
    return p1 || p2;
  };
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      if (isPattern(modules[r], c)) score += 40;
    }
  }
  const colBuf = new Array<boolean>(n);
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < n; r++) colBuf[r] = modules[r][c];
    for (let r = 0; r <= n - 11; r++) {
      if (isPattern(colBuf, r)) score += 40;
    }
  }

  // Rule 4: dark/light balance
  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (modules[r][c]) darkCount++;
  }
  const pct = (darkCount * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  score += k * 10;

  return score;
}

/**
 * Encode arbitrary UTF-8 string into an ISO 18004 QR Code matrix (Byte mode, V1-V10).
 * Defaults to EC level M, automatically falling back to L if payload exceeds V10-M (216 bytes).
 */
export function encodeQrMatrix(data: string, preferredEcLevel: QrEcLevel = "M"): QrMatrix {
  const bytes = utf8Bytes(data);
  let ecLevel = preferredEcLevel;
  let version: number;
  try {
    version = selectVersion(bytes.length, ecLevel);
  } catch (err) {
    if (ecLevel === "M") {
      ecLevel = "L";
      version = selectVersion(bytes.length, ecLevel);
    } else {
      throw err;
    }
  }

  const codewords = buildCodewords(bytes, version, ecLevel);
  const bitStream: boolean[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) bitStream.push(((cw >>> b) & 1) === 1);
  }
  for (let r = 0; r < REMAINDER_BITS[version - 1]; r++) bitStream.push(false);

  const { modules: base, isFunction } = buildFunctionTemplate(version);
  const n = base.length;

  // Place data bits in ISO 18004 zig-zag order
  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing column
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunction[r][c]) continue;
        base[r][c] = bitIdx < bitStream.length ? bitStream[bitIdx++] : false;
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 mask patterns and pick lowest penalty
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules: boolean[][] = base;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : val !== maskBit(mask, r, c)))
    );
    drawFormatBits(candidate, ecLevel, mask);
    const p = penaltyScore(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return {
    version,
    size: n,
    ecLevel,
    mask: bestMask,
    modules: bestModules
  };
}

/**
 * Render an ISO 18004 QR Code as a crisp SVG with a 4-module quiet zone.
 */
export function renderQrSvg(data: string, size = 168, ecLevel: QrEcLevel = "M"): string {
  const qr = encodeQrMatrix(data, ecLevel);
  const quiet = 4;
  const vb = qr.size + quiet * 2;

  // Coalesce horizontal runs into single rects for compact crisp SVG output
  const rects: string[] = [];
  for (let r = 0; r < qr.size; r++) {
    const row = qr.modules[r];
    let c = 0;
    while (c < qr.size) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < qr.size && row[c]) c++;
      rects.push(`<rect x="${start + quiet}" y="${r + quiet}" width="${c - start}" height="1"/>`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${vb}" height="${vb}" fill="#ffffff"/><g fill="#111214">${rects.join("")}</g></svg>`;
}
