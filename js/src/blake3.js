// BLAKE3 with a 32-byte output, written from the public specification: the hash and the key derivation modes.
// The tests check it against the published test values.
const IV = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19)
const PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8]
const CHUNK_START = 1, CHUNK_END = 2, PARENT = 4, ROOT = 8, DERIVE_CONTEXT = 32, DERIVE_MATERIAL = 64

/** @param {Uint32Array} v */
function g(v, a, b, c, d, x, y) {
  v[a] += v[b] + x
  let t = v[d] ^ v[a]
  v[d] = (t >>> 16) | (t << 16)
  v[c] += v[d]
  t = v[b] ^ v[c]
  v[b] = (t >>> 12) | (t << 20)
  v[a] += v[b] + y
  t = v[d] ^ v[a]
  v[d] = (t >>> 8) | (t << 24)
  v[c] += v[d]
  t = v[b] ^ v[c]
  v[b] = (t >>> 7) | (t << 25)
}

/** @param {Uint32Array} cv @param {Uint32Array} words */
function compress(cv, words, counter, length, flags) {
  const v = new Uint32Array(16)
  v.set(cv)
  v.set(IV.subarray(0, 4), 8)
  v[12] = counter
  v[13] = counter / 0x100000000
  v[14] = length
  v[15] = flags
  let m = words
  for (let r = 0; ; r++) {
    g(v, 0, 4, 8, 12, m[0], m[1])
    g(v, 1, 5, 9, 13, m[2], m[3])
    g(v, 2, 6, 10, 14, m[4], m[5])
    g(v, 3, 7, 11, 15, m[6], m[7])
    g(v, 0, 5, 10, 15, m[8], m[9])
    g(v, 1, 6, 11, 12, m[10], m[11])
    g(v, 2, 7, 8, 13, m[12], m[13])
    g(v, 3, 4, 9, 14, m[14], m[15])
    if (r === 6) break
    const old = m
    m = Uint32Array.from(PERM, (i) => old[i])
  }
  return Uint32Array.from({ length: 8 }, (_, i) => v[i] ^ v[i + 8])
}

/** @param {Uint8Array} block */
function wordsOf(block) {
  const w = new Uint32Array(16)
  for (let i = 0; i < block.length; i++) w[i >> 2] |= block[i] << (8 * (i & 3))
  return w
}

/** @param {Uint8Array} data @param {Uint32Array} key */
function tree(data, first, count, key, flags, root) {
  if (count > 1) {
    const left = 2 ** (31 - Math.clz32(count - 1))
    const words = new Uint32Array(16)
    words.set(tree(data, first, left, key, flags, 0))
    words.set(tree(data, first + left, count - left, key, flags, 0), 8)
    return compress(key, words, 0, 64, flags | PARENT | root)
  }
  const chunk = data.subarray(first * 1024, (first + 1) * 1024)
  const blocks = Math.max(1, Math.ceil(chunk.length / 64))
  let cv = key
  for (let b = 0; b < blocks; b++) {
    const block = chunk.subarray(b * 64, (b + 1) * 64)
    cv = compress(cv, wordsOf(block), first, block.length, flags | (b === 0 ? CHUNK_START : 0) | (b === blocks - 1 ? CHUNK_END | root : 0))
  }
  return cv
}

const run = (data, key, flags) => tree(data, 0, Math.max(1, Math.ceil(data.length / 1024)), key, flags, ROOT)
const bytesOf = (/** @type {Uint32Array} */ w) => Uint8Array.from({ length: 32 }, (_, i) => w[i >> 2] >>> (8 * (i & 3)))

/** @param {Uint8Array} data @returns {Uint8Array} 32 bytes */
export const blake3 = (data) => bytesOf(run(data, IV, 0))

/** The key derivation mode of BLAKE3. @param {string} context @param {Uint8Array} material @returns {Uint8Array} 32 bytes */
export const deriveKey = (context, material) => bytesOf(run(material, run(new TextEncoder().encode(context), IV, DERIVE_CONTEXT), DERIVE_MATERIAL))
