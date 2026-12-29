/**
 * Pure TypeScript, zero-dependency QR Code Encoder (ISO/IEC 18004).
 * - Mode: Byte (UTF-8)
 * - Error Correction Level: M (~15% recovery)
 * - Versions: 1–10 (up to 213 UTF-8 bytes, ideal for UPI payment URIs)
 * - Full GF(256) Reed-Solomon (primitive polynomial 0x11d)
 * - Optimal data masking (ISO penalty rules 1–4)
 * - Quiet zone applied when rendering SVG or PDF
 */

interface VersionSpec {
  version: number;
  totalDataCodewords: number;
  ecCodewordsPerBlock: number;
  group1Blocks: number;
  group1DataCodewords: number;
  group2Blocks: number;
  group2DataCodewords: number;
  alignmentCenters: readonly number[];
  remainderBits: number;
}

// ISO/IEC 18004 Error Correction Level M tables for Versions 1–10
const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, totalDataCodewords: 16, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCodewords: 16, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [], remainderBits: 0 },
  { version: 2, totalDataCodewords: 28, ecCodewordsPerBlock: 16, group1Blocks: 1, group1DataCodewords: 28, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 18], remainderBits: 7 },
  { version: 3, totalDataCodewords: 44, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 44, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 22], remainderBits: 7 },
  { version: 4, totalDataCodewords: 64, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 32, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 26], remainderBits: 7 },
  { version: 5, totalDataCodewords: 86, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 43, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 30], remainderBits: 7 },
  { version: 6, totalDataCodewords: 108, ecCodewordsPerBlock: 16, group1Blocks: 4, group1DataCodewords: 27, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 34], remainderBits: 7 },
  { version: 7, totalDataCodewords: 124, ecCodewordsPerBlock: 18, group1Blocks: 4, group1DataCodewords: 31, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 22, 38], remainderBits: 3 },
  { version: 8, totalDataCodewords: 154, ecCodewordsPerBlock: 22, group1Blocks: 2, group1DataCodewords: 38, group2Blocks: 2, group2DataCodewords: 39, alignmentCenters: [6, 24, 42], remainderBits: 3 },
  { version: 9, totalDataCodewords: 182, ecCodewordsPerBlock: 22, group1Blocks: 3, group1DataCodewords: 36, group2Blocks: 2, group2DataCodewords: 37, alignmentCenters: [6, 26, 46], remainderBits: 3 },
  { version: 10, totalDataCodewords: 216, ecCodewordsPerBlock: 26, group1Blocks: 4, group1DataCodewords: 43, group2Blocks: 1, group2DataCodewords: 44, alignmentCenters: [6, 28, 50], remainderBits: 3 },
];

// GF(256) exponent and logarithm lookup tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  const logA = GF_LOG[a] ?? 0;
  const logB = GF_LOG[b] ?? 0;
  return GF_EXP[logA + logB] ?? 0;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j++) {
      const coeff = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const ecc = new Uint8Array(ecCount);

  for (let i = 0; i < data.length; i++) {
    const factor = (data[i] ?? 0) ^ (ecc[0] ?? 0);
    for (let j = 0; j < ecCount - 1; j++) {
      ecc[j] = ecc[j + 1] ?? 0;
    }
    ecc[ecCount - 1] = 0;

    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        ecc[j] = (ecc[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
      }
    }
  }

  return ecc;
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const headerBits = 4 + countBits;
    const maxBytes = Math.floor((spec.totalDataCodewords * 8 - headerBits) / 8);
    if (byteLength <= maxBytes) {
      return spec;
    }
  }
  throw new Error(`QR payload too long (${byteLength} bytes). Maximum supported is 213 bytes.`);
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };

  // Byte mode indicator = 0100
  pushBits(0b0100, 4);

  // Character count indicator (8 bits for v1–9, 16 bits for v10)
  const countBits = spec.version <= 9 ? 8 : 16;
  pushBits(bytes.length, countBits);

  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i] ?? 0, 8);
  }

  const maxBits = spec.totalDataCodewords * 8;
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);

  // Byte alignment padding
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = new Uint8Array(spec.totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) {
      val = (val << 1) | (bits[i + j] ?? 0);
    }
    codewords[byteIdx++] = val;
  }

  // Alternating pad bytes 0xEC, 0x11
  let toggle = true;
  while (byteIdx < spec.totalDataCodewords) {
    codewords[byteIdx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }

  return codewords;
}

function buildFinalBitstream(dataCodewords: Uint8Array, spec: VersionSpec): number[] {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let b = 0; b < spec.group1Blocks; b++) {
    const block = dataCodewords.slice(offset, offset + spec.group1DataCodewords);
    offset += spec.group1DataCodewords;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEcc(block, spec.ecCodewordsPerBlock));
  }
  for (let b = 0; b < spec.group2Blocks; b++) {
    const block = dataCodewords.slice(offset, offset + spec.group2DataCodewords);
    offset += spec.group2DataCodewords;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEcc(block, spec.ecCodewordsPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(spec.group1DataCodewords, spec.group2DataCodewords);
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        interleaved.push(block[i] ?? 0);
      }
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (const block of ecBlocks) {
      if (i < block.length) {
        interleaved.push(block[i] ?? 0);
      }
    }
  }

  const bits: number[] = [];
  for (const cw of interleaved) {
    for (let bit = 7; bit >= 0; bit--) {
      bits.push((cw >>> bit) & 1);
    }
  }
  for (let r = 0; r < spec.remainderBits; r++) {
    bits.push(0);
  }
  return bits;
}

function computeFormatBits(mask: number): number {
  // Error Correction Level M = 00
  const data = (0b00 << 3) | (mask & 0x7);
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const gen = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function createGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function setModule(
  modules: boolean[][],
  isFunction: boolean[][],
  row: number,
  col: number,
  dark: boolean,
): void {
  const mRow = modules[row];
  const fRow = isFunction[row];
  if (mRow && fRow) {
    mRow[col] = dark;
    fRow[col] = true;
  }
}

function drawFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  startRow: number,
  startCol: number,
  size: number,
): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = startRow + dr;
      const c = startCol + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const isOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      setModule(modules, isFunction, r, c, inFinder && (isOuter || isInner));
    }
  }
}

function drawAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  centerRow: number,
  centerCol: number,
): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setModule(modules, isFunction, centerRow + dr, centerCol + dc, dist !== 1);
    }
  }
}

function drawFormatInfo(
  modules: boolean[][],
  isFunction: boolean[][],
  mask: number,
  size: number,
): void {
  const bits = computeFormatBits(mask);

  // First copy (around top-left finder)
  for (let i = 0; i <= 5; i++) {
    setModule(modules, isFunction, 8, i, ((bits >>> (14 - i)) & 1) === 1);
  }
  setModule(modules, isFunction, 8, 7, ((bits >>> 8) & 1) === 1);
  setModule(modules, isFunction, 8, 8, ((bits >>> 7) & 1) === 1);
  setModule(modules, isFunction, 7, 8, ((bits >>> 6) & 1) === 1);
  for (let i = 9; i < 15; i++) {
    setModule(modules, isFunction, 14 - i, 8, ((bits >>> (14 - i)) & 1) === 1);
  }

  // Second copy (bottom-left and top-right)
  for (let i = 0; i < 7; i++) {
    setModule(modules, isFunction, size - 1 - i, 8, ((bits >>> (14 - i)) & 1) === 1);
  }
  for (let i = 7; i < 15; i++) {
    setModule(modules, isFunction, 8, size - 15 + i, ((bits >>> (14 - i)) & 1) === 1);
  }

  // Fixed dark module
  setModule(modules, isFunction, size - 8, 8, true);
}

function drawVersionInfo(
  modules: boolean[][],
  isFunction: boolean[][],
  version: number,
  size: number,
): void {
  if (version < 7) return;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setModule(modules, isFunction, b, a, dark);
    setModule(modules, isFunction, a, b, dark);
  }
}

function shouldMask(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function buildBaseMatrix(spec: VersionSpec): { modules: boolean[][]; isFunction: boolean[][]; size: number } {
  const size = 17 + spec.version * 4;
  const modules = createGrid(size);
  const isFunction = createGrid(size);

  // Finder patterns + separators
  drawFinderPattern(modules, isFunction, 0, 0, size);
  drawFinderPattern(modules, isFunction, 0, size - 7, size);
  drawFinderPattern(modules, isFunction, size - 7, 0, size);

  // Alignment patterns
  const centers = spec.alignmentCenters;
  for (const r of centers) {
    for (const c of centers) {
      const overlapsTopLeft = r <= 8 && c <= 8;
      const overlapsTopRight = r <= 8 && c >= size - 8;
      const overlapsBottomLeft = r >= size - 8 && c <= 8;
      if (!overlapsTopLeft && !overlapsTopRight && !overlapsBottomLeft) {
        drawAlignmentPattern(modules, isFunction, r, c);
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    if (!(isFunction[6]?.[i])) {
      setModule(modules, isFunction, 6, i, dark);
    }
    if (!(isFunction[i]?.[6])) {
      setModule(modules, isFunction, i, 6, dark);
    }
  }

  // Reserve format info cells (values filled during mask selection)
  drawFormatInfo(modules, isFunction, 0, size);
  drawVersionInfo(modules, isFunction, spec.version, size);

  return { modules, isFunction, size };
}

function placeDataBits(
  modules: boolean[][],
  isFunction: boolean[][],
  bits: readonly number[],
  size: number,
): void {
  let bitIdx = 0;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const col = rightCol - dc;
        if (isFunction[row]?.[col]) continue;
        const mRow = modules[row];
        if (mRow) {
          mRow[col] = (bits[bitIdx++] ?? 0) === 1;
        }
      }
    }
    upward = !upward;
  }
}

function applyMask(
  baseModules: boolean[][],
  isFunction: boolean[][],
  mask: number,
  size: number,
): boolean[][] {
  const result = createGrid(size);
  for (let r = 0; r < size; r++) {
    const srcRow = baseModules[r];
    const fnRow = isFunction[r];
    const dstRow = result[r];
    if (!srcRow || !fnRow || !dstRow) continue;
    for (let c = 0; c < size; c++) {
      const val = srcRow[c] ?? false;
      dstRow[c] = fnRow[c] ? val : shouldMask(mask, r, c) ? !val : val;
    }
  }
  const fnCopy = createGrid(size);
  drawFormatInfo(result, fnCopy, mask, size);
  return result;
}

function computePenalty(matrix: boolean[][], size: number): number {
  let penalty = 0;

  // Rule 1: runs of 5+ same-colored modules in rows and columns
  const scoreRun = (runLen: number): number => (runLen >= 5 ? 3 + (runLen - 5) : 0);

  for (let r = 0; r < size; r++) {
    let runColor = matrix[r]?.[0] ?? false;
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const color = matrix[r]?.[c] ?? false;
      if (color === runColor) {
        runLen++;
      } else {
        penalty += scoreRun(runLen);
        runColor = color;
        runLen = 1;
      }
    }
    penalty += scoreRun(runLen);
  }

  for (let c = 0; c < size; c++) {
    let runColor = matrix[0]?.[c] ?? false;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const color = matrix[r]?.[c] ?? false;
      if (color === runColor) {
        runLen++;
      } else {
        penalty += scoreRun(runLen);
        runColor = color;
        runLen = 1;
      }
    }
    penalty += scoreRun(runLen);
  }

  // Rule 2: 2x2 blocks of the same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = matrix[r]?.[c] ?? false;
      if (
        (matrix[r]?.[c + 1] ?? false) === color &&
        (matrix[r + 1]?.[c] ?? false) === color &&
        (matrix[r + 1]?.[c + 1] ?? false) === color
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4-module white zone
  const pA = [true, false, true, true, true, false, true, false, false, false, false];
  const pB = [false, false, false, false, true, false, true, true, true, false, true];
  const matchesPattern = (line: boolean[], start: number, pattern: boolean[]): boolean => {
    for (let i = 0; i < pattern.length; i++) {
      if ((line[start + i] ?? false) !== pattern[i]) return false;
    }
    return true;
  };

  for (let r = 0; r < size; r++) {
    const row = matrix[r] ?? [];
    for (let c = 0; c <= size - 11; c++) {
      if (matchesPattern(row, c, pA) || matchesPattern(row, c, pB)) {
        penalty += 40;
      }
    }
  }

  for (let c = 0; c < size; c++) {
    const col: boolean[] = new Array<boolean>(size);
    for (let r = 0; r < size; r++) {
      col[r] = matrix[r]?.[c] ?? false;
    }
    for (let r = 0; r <= size - 11; r++) {
      if (matchesPattern(col, r, pA) || matchesPattern(col, r, pB)) {
        penalty += 40;
      }
    }
  }

  // Rule 4: balance of dark modules vs 50%
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < size; c++) {
      if (row[c]) darkCount++;
    }
  }
  const total = size * size;
  const percent = (darkCount * 100) / total;
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Encodes a UTF-8 string into an N×N boolean QR code matrix (Error Correction Level M).
 * `true` represents a dark module, `false` represents a light module.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalBits = buildFinalBitstream(dataCodewords, spec);
  const { modules, isFunction, size } = buildBaseMatrix(spec);

  placeDataBits(modules, isFunction, finalBits, size);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestMatrix = modules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(modules, isFunction, mask, size);
    const penalty = computePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }

  // Ensure format info reflects chosen mask (bestMatrix already includes it).
  void bestMask;
  return bestMatrix;
}

/**
 * Renders a QR boolean matrix as a crisp inline SVG with configurable pixel size
 * and ISO quiet zone (default 4 modules).
 */
export function qrMatrixToSvg(
  matrix: boolean[][],
  sizePx = 200,
  quietZone = 4,
): string {
  const count = matrix.length;
  const zone = Math.max(0, Math.floor(quietZone));
  const viewBoxSize = count + zone * 2;
  const pathParts: string[] = [];

  for (let r = 0; r < count; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < count; c++) {
      if (row[c]) {
        pathParts.push(`M${c + zone},${r + zone}h1v1h-1z`);
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="UPI Payment QR Code">`,
    `<rect width="${viewBoxSize}" height="${viewBoxSize}" fill="#ffffff"/>`,
    `<path d="${pathParts.join('')}" fill="#111827"/>`,
    `</svg>`,
  ].join('');
}
