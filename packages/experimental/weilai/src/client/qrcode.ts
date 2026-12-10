/**
 * Pure TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1..14).
 * Zero dependencies; renders directly to a compact SVG path for pairing QR codes.
 */

interface VersionSpec {
  version: number
  totalCodewords: number
  ecPerBlock: number
  blocks: readonly [count: number, dataCodewords: number][]
  alignment: readonly number[]
}

// ISO/IEC 18004 Table 9 (Error Correction Level L) + Table E.1 alignment centers.
const VERSIONS: readonly VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 7, blocks: [[1, 19]], alignment: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 10, blocks: [[1, 34]], alignment: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 15, blocks: [[1, 55]], alignment: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 20, blocks: [[1, 80]], alignment: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 26, blocks: [[1, 108]], alignment: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 18, blocks: [[2, 68]], alignment: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 20, blocks: [[2, 78]], alignment: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 24, blocks: [[2, 97]], alignment: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 30, blocks: [[2, 116]], alignment: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], alignment: [6, 28, 50] },
  { version: 11, totalCodewords: 404, ecPerBlock: 20, blocks: [[4, 81]], alignment: [6, 30, 54] },
  { version: 12, totalCodewords: 466, ecPerBlock: 24, blocks: [[2, 92], [2, 93]], alignment: [6, 32, 58] },
  { version: 13, totalCodewords: 532, ecPerBlock: 26, blocks: [[4, 107]], alignment: [6, 34, 62] },
  { version: 14, totalCodewords: 581, ecPerBlock: 30, blocks: [[3, 115], [1, 116]], alignment: [6, 26, 46, 66] },
]

// Format info bits for ECC Level L (bits 01) and mask patterns 0..7 (already XORed with 0x5412).
const FORMAT_BITS_L: readonly number[] = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
]

// Version info 18-bit BCH codes for versions 7..14.
const VERSION_BITS: readonly number[] = [
  0x07c94, 0x085bc, 0x09a99, 0x0a4d3, 0x0bbf6, 0x0c762, 0x0d847, 0x0e60d,
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x >= 256) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i] ?? 1
    for (let j = 0; j < poly.length; j++) {
      const coeff = poly[j] ?? 0
      next[j] = (next[j] ?? 0) ^ coeff
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0)
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    for (let j = 0; j < ecCount; j++) {
      rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor)
    }
  }
  return rem
}

function capacityBytes(spec: VersionSpec): number {
  let totalData = 0
  for (const [count, dc] of spec.blocks) totalData += count * dc
  const headerBits = 4 + (spec.version < 10 ? 8 : 16)
  return Math.floor((totalData * 8 - headerBits) / 8)
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  let totalData = 0
  for (const [count, dc] of spec.blocks) totalData += count * dc
  const bits: number[] = []
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }

  // Mode: Byte (0100)
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version < 10 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  const maxBits = totalData * 8
  const terminator = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords = new Uint8Array(totalData)
  const byteLen = bits.length / 8
  for (let i = 0; i < byteLen; i++) {
    let val = 0
    for (let b = 0; b < 8; b++) val = (val << 1) | (bits[i * 8 + b] ?? 0)
    codewords[i] = val
  }
  const pads = [0xec, 0x11]
  for (let i = byteLen; i < totalData; i++) {
    codewords[i] = pads[(i - byteLen) & 1] ?? 0xec
  }
  return codewords
}

function interleaveBlocks(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (const [count, dc] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + dc)
      offset += dc
      dataBlocks.push(slice)
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock))
    }
  }
  const out = new Uint8Array(spec.totalCodewords)
  let outPos = 0
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length))
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) out[outPos++] = block[col] ?? 0
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (const block of ecBlocks) {
      out[outPos++] = block[col] ?? 0
    }
  }
  return out
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function penaltyScore(modules: Uint8Array, size: number): number {
  let score = 0
  const at = (r: number, c: number): number => modules[r * size + c] ?? 0

  // Rule 1: runs of 5+ same color in rows and cols
  for (let r = 0; r < size; r++) {
    let runColor = at(r, 0)
    let runLen = 1
    for (let c = 1; c < size; c++) {
      const v = at(r, c)
      if (v === runColor) {
        runLen++
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = v
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c++) {
    let runColor = at(0, c)
    let runLen = 1
    for (let r = 1; r < size; r++) {
      const v = at(r, c)
      if (v === runColor) {
        runLen++
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = v
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = at(r, c)
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0
  for (const m of modules) dark += m
  const pct = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(pct - 50) / 5) * 10
  return score
}

/** Encoded QR code square matrix. */
export interface QrMatrix {
  size: number
  modules: Uint8Array
}

/**
 * Encode arbitrary UTF-8 text into an ISO/IEC 18004 QR matrix (ECC Level L).
 * @param text - payload string (URL or JSON pairing payload).
 * @returns square binary module grid (`1` = dark, `0` = light).
 */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = VERSIONS.find(v => bytes.length <= capacityBytes(v))
  if (!spec) throw new RangeError(`QR payload too long (${String(bytes.length)} bytes)`)

  const size = spec.version * 4 + 17
  const modules = new Uint8Array(size * size)
  const isFunction = new Uint8Array(size * size)

  const setFn = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    const idx = r * size + c
    modules[idx] = dark ? 1 : 0
    isFunction[idx] = 1
  }

  // Finder patterns + separators
  const drawFinder = (top: number, left: number): void => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || c < 0 || r >= size || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFn(r, c, inOuter && (border || core))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const centers = spec.alignment
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFn(r + dr, c + dc, dark)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFn(8, i, false)
      setFn(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false)
    setFn(size - 1 - i, 8, false)
  }
  setFn(size - 8, 8, true)

  // Version info (versions 7+)
  if (spec.version >= 7) {
    const vBits = VERSION_BITS[spec.version - 7] ?? 0
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFn(a, b, bit)
      setFn(b, a, bit)
    }
  }

  // Place data bits in upward/downward zigzag columns
  const codewords = interleaveBlocks(encodeDataCodewords(bytes, spec), spec)
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx
        const idx = row * size + c
        if (isFunction[idx]) continue
        let dark = false
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3] ?? 0
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx++
        }
        modules[idx] = dark ? 1 : 0
      }
    }
    upward = !upward
  }

  // Choose lowest-penalty mask
  let bestMask = 0
  let bestScore = Number.POSITIVE_INFINITY
  let bestModules = modules

  for (let mask = 0; mask < 8; mask++) {
    const trial = new Uint8Array(modules)
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c
        if (!isFunction[idx] && maskBit(mask, r, c)) {
          trial[idx] = (trial[idx] ?? 0) ^ 1
        }
      }
    }
    // Write format info bits
    const fmt = FORMAT_BITS_L[mask] ?? 0
    const writeFmt = (r: number, c: number, bitIndex: number): void => {
      trial[r * size + c] = (fmt >>> bitIndex) & 1
    }
    for (let i = 0; i <= 5; i++) writeFmt(8, i, 14 - i)
    writeFmt(8, 7, 8)
    writeFmt(8, 8, 7)
    writeFmt(7, 8, 6)
    for (let i = 0; i <= 5; i++) writeFmt(5 - i, 8, 5 - i)
    for (let i = 0; i <= 6; i++) writeFmt(size - 1 - i, 8, 14 - i)
    for (let i = 0; i <= 7; i++) writeFmt(8, size - 8 + i, 7 - i)

    const score = penaltyScore(trial, size)
    if (score < bestScore) {
      bestScore = score
      bestMask = mask
      bestModules = trial
    }
  }
  void bestMask
  return { size, modules: bestModules }
}

/**
 * Render a QR matrix into an SVG `<path>` `d` attribute with quiet-zone margin.
 * @param text - text to encode.
 * @param margin - quiet-zone modules on each side (default 3).
 * @returns viewBox size and merged path data.
 */
export function encodeQrSvgPath(text: string, margin = 3): { viewBox: number; path: string } {
  const { size, modules } = encodeQrMatrix(text)
  const parts: string[] = []
  for (let r = 0; r < size; r++) {
    let c = 0
    while (c < size) {
      if (modules[r * size + c]) {
        const start = c
        while (c < size && modules[r * size + c]) c++
        parts.push(`M${String(start + margin)} ${String(r + margin)}h${String(c - start)}v1h-${String(c - start)}z`)
      } else {
        c++
      }
    }
  }
  return { viewBox: size + margin * 2, path: parts.join('') }
}
