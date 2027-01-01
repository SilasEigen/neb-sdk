// bech32m addresses: the 32-byte lock of a classic address (spec/node.md section 5.2), or the byte 3 and the 32-byte
// lock of an address spent by a post-quantum key (spec/pq-locks.md section 8).
const PREFIX = 'neb'
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
const BECH32M = 0x2bc830a3
const EXPANDED = [3, 3, 3, 0, 14, 5, 2] // the prefix "neb" as the checksum reads it

/** Lock types: a single Ed25519 key, and a committed key. */
export const SINGLE = 1, KEYED = 3

/**
 * What an output pays to.
 * @typedef {{ type: number, data: Uint8Array }} Lock
 */

/** @param {number[]} values */
function polymod(values) {
  let chk = 1
  for (const v of [...EXPANDED, ...values]) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GENERATOR[i]
  }
  return chk >>> 0
}

/** The address of a lock. @param {Lock} lock */
export function encodeAddress({ type, data }) {
  if (data.length !== 32 || (type !== SINGLE && type !== KEYED)) throw new TypeError('this lock has no address')
  const values = []
  let acc = 0, bits = 0
  for (const b of type === KEYED ? [KEYED, ...data] : data) {
    acc = ((acc << 8) | b) & 0xfff
    for (bits += 8; bits >= 5; ) values.push((acc >> (bits -= 5)) & 31)
  }
  if (bits > 0) values.push((acc << (5 - bits)) & 31)
  const mod = polymod([...values, 0, 0, 0, 0, 0, 0]) ^ BECH32M
  for (let i = 5; i >= 0; i--) values.push((mod >>> (5 * i)) & 31)
  return PREFIX + '1' + values.map((v) => CHARSET[v]).join('')
}

/** The lock an address pays to. Throws when the text is not a NEB address. @param {string} address @returns {Lock} */
export function decodeAddress(address) {
  const bad = () => new TypeError('not a NEB address') // the text is left out: it could be a secret pasted by mistake
  if (typeof address !== 'string' || (address !== address.toLowerCase() && address !== address.toUpperCase())) throw bad()
  const s = address.toLowerCase()
  if (!s.startsWith(PREFIX + '1') || (s.length !== 62 && s.length !== 63)) throw bad()
  const values = Array.from(s.slice(4), (c) => CHARSET.indexOf(c))
  if (values.includes(-1) || polymod(values) !== BECH32M) throw bad()
  const bytes = []
  let acc = 0, bits = 0
  for (const v of values.slice(0, -6)) {
    acc = ((acc << 5) | v) & 0xfff
    if ((bits += 5) >= 8) bytes.push((acc >> (bits -= 8)) & 255)
  }
  if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0) throw bad()
  if (bytes.length === 32) return { type: SINGLE, data: Uint8Array.from(bytes) }
  if (bytes.length === 33 && bytes[0] === KEYED) return { type: KEYED, data: Uint8Array.from(bytes.slice(1)) }
  throw bad()
}
