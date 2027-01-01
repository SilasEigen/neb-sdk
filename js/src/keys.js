// Keys. Every signature of the package is made here, by the crypto module of Node.js.
import { createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto'
import { KEYED, SINGLE, encodeAddress } from './address.js'
import { blake3, deriveKey } from './blake3.js'
import { concat, hex, tagged, unhex } from './bytes.js'
import { MAINNET } from './network.js'

// PKCS #8 of a 32-byte seed (RFC 8410 for Ed25519, RFC 9881 for ML-DSA-65), up to the seed itself.
const ED25519 = unhex('302e020100300506032b657004220420')
const ML_DSA_65 = unhex('3034020100300b0609608648016503040312042280' + '20')
/** The algorithm byte of an Ed25519 key and an ML-DSA-65 key that sign together (spec/pq-locks.md section 2). */
const PAIR = 2
/** The public key and the signature of such a pair, in bytes. */
export const PAIR_KEY_BYTES = 32 + 1952, PAIR_SIGNATURE_BYTES = 64 + 3309

/** @param {Uint8Array} prefix @param {Uint8Array} seed @param {number} size the public key, at the end of its encoding */
function signer(prefix, seed, size) {
  const key = createPrivateKey({ key: Buffer.from(concat(prefix, seed)), format: 'der', type: 'pkcs8' })
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' })
  return { public: Uint8Array.from(spki.subarray(spki.length - size)), sign: (/** @type {Uint8Array} */ m) => Uint8Array.from(sign(null, m, key)) }
}

/**
 * One 32-byte secret and its two addresses, the same as those of `neb-wallet` for that secret.
 *
 * `address` is post-quantum: an Ed25519 signature and an ML-DSA-65 signature spend it together. `classicAddress` is
 * spent by an Ed25519 signature alone.
 */
export class Key {
  #secret
  #single
  #ed25519
  #mlDsa

  /** @param {Uint8Array} secret @param {import('./network.js').Network} network */
  constructor(secret, network) {
    if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new TypeError('a secret is 32 bytes')
    this.#secret = Uint8Array.from(secret)
    // the keys of the post-quantum address belong to one chain (neb-wallet, src/pq.rs)
    const derive = (/** @type {string} */ use) => deriveKey(`neb-wallet v1 pair ${use} key`, concat(this.#secret, unhex(network.chainId, 32)))
    this.#single = signer(ED25519, this.#secret, 32)
    this.#ed25519 = signer(ED25519, derive('ed25519'), 32)
    this.#mlDsa = signer(ML_DSA_65, derive('ml-dsa-65'), 1952)
    this.pairPublic = concat(this.#ed25519.public, this.#mlDsa.public)
    /** What a lock holds of the post-quantum key. */
    this.commitment = tagged('key', Uint8Array.of(PAIR), this.pairPublic)
    this.chainId = network.chainId
    this.address = encodeAddress({ type: KEYED, data: this.commitment })
    /** @type {import('./address.js').Lock} the lock of the classic address */
    this.single = { type: SINGLE, data: blake3(this.#single.public) }
    this.classicAddress = encodeAddress(this.single)
  }

  /** A new key from the random generator of the system. */
  static generate(network = MAINNET) {
    return new Key(Uint8Array.from(randomBytes(32)), network)
  }

  /** The key of a secret written in 64 hexadecimal characters. @param {string} secret */
  static fromSecret(secret, network = MAINNET) {
    return new Key(unhex(secret, 32), network)
  }

  /** The secret in hexadecimal. Whoever holds it can spend the coins of both addresses. */
  secret() {
    return hex(this.#secret)
  }

  /** The 96-byte witness of a classic address. @param {Uint8Array} message */
  signSingle(message) {
    return concat(this.#single.public, this.#single.sign(message))
  }

  /** The witness that spends a lock held by the post-quantum key. @param {Uint8Array} message */
  signPair(message) {
    return concat(Uint8Array.of(3, PAIR), this.pairPublic, this.#ed25519.sign(message), this.#mlDsa.sign(message))
  }

  /** The secret stays out of logs and of JSON. */
  toJSON() {
    return { address: this.address, classicAddress: this.classicAddress }
  }
  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `Key(${this.address})`
  }
}
