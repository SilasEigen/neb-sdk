// Byte helpers and the tagged hash of spec/node.md section 3.
import { blake3 } from './blake3.js'

const text = new TextEncoder()

/** @param {Uint8Array} b */
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

/** @param {string} s @param {number} [length] the number of bytes it must hold */
export function unhex(s, length) {
  if (typeof s !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(s)) throw new TypeError('not hexadecimal')
  if (length !== undefined && s.length !== 2 * length) throw new TypeError(`expected ${length} bytes in hexadecimal`)
  return Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16))
}

/** @param {...Uint8Array} parts */
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** `v` as `size` little-endian bytes. @param {bigint | number} v @param {number} size */
export function le(v, size) {
  let n = BigInt(v)
  const out = new Uint8Array(size)
  for (let i = 0; i < size; i++, n >>= 8n) out[i] = Number(n & 255n)
  if (n !== 0n) throw new RangeError('integer out of range')
  return out
}

/** @param {number} n */
export const varint = (n) => (n < 0xfd ? Uint8Array.of(n) : n < 0x10000 ? concat(Uint8Array.of(0xfd), le(n, 2)) : concat(Uint8Array.of(0xfe), le(n, 4)))

/** @param {string} tag @param {...Uint8Array} parts */
export const tagged = (tag, ...parts) => blake3(concat(text.encode(tag), ...parts))

/** Reads a byte string from the front. */
export class Reader {
  at = 0
  /** @param {Uint8Array} data */
  constructor(data) {
    this.data = data
  }
  /** @param {number} n */
  take(n) {
    if (this.at + n > this.data.length) throw new Error('truncated data')
    return this.data.subarray(this.at, (this.at += n))
  }
  /** @param {number} size */
  uint(size) {
    return this.take(size).reduceRight((v, x) => (v << 8n) | BigInt(x), 0n)
  }
  varint() {
    const first = this.take(1)[0]
    if (first < 0xfd) return first
    const [size, low] = first === 0xfd ? [2, 0xfdn] : first === 0xfe ? [4, 0x10000n] : [8, 0x100000000n]
    const v = this.uint(size)
    if (v < low || v > 0xffffffffn) throw new Error('bad count')
    return Number(v)
  }
}
