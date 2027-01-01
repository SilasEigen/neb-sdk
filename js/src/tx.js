// Transactions: amounts, coin selection, encoding and signatures (spec/node.md section 5, spec/pq-locks.md sections 5
// and 6). Selection and fee are those of neb-wallet, so the same coins and the same payment give the same transaction.
import { KEYED } from './address.js'
import { concat, hex, le, tagged, unhex, varint } from './bytes.js'
import { PAIR_KEY_BYTES, PAIR_SIGNATURE_BYTES } from './keys.js'

/** Base units in one NEB. */
export const COIN = 100_000_000n
/** The fee of a payment; one whose size in bytes is larger pays one base unit per byte. */
export const FEE = 10_000n
/** A change below this goes to the fee. */
const DUST = 1_000n
const MAX_INPUTS = 255, MAX_OUTPUTS = 255, MAX_TX_BYTES = 100_000
const MAX_AMOUNT = (1n << 64n) - 1n
const NO_WITNESS = new Uint8Array(0)

/** @typedef {import('./address.js').Lock} Lock */
/**
 * An unspent output.
 * @typedef {{ txid: string, index: number, amount: bigint, lock: Lock, height: number, coinbase: boolean }} Utxo
 */
/**
 * What spends a lock: `null` for the Ed25519 key of a classic address, a commitment for the key that took over.
 * @typedef {null | { closed: true } | { key: string }} LockState
 */
/**
 * A signed transaction. Keep it until it is confirmed: sending it again can never pay twice.
 * @typedef {{ txid: string, hex: string, fee: bigint, change: bigint, height: number }} Payment
 */

/** "1.5" NEB in base units. @param {string} text */
export function parseAmount(text) {
  const m = typeof text === 'string' ? /^(\d{1,12})(?:\.(\d{1,8}))?$/.exec(text) : null
  if (!m) throw new TypeError(`not an amount in NEB, with at most 8 decimals: ${text}`)
  const v = BigInt(m[1]) * COIN + BigInt((m[2] ?? '').padEnd(8, '0'))
  if (v > MAX_AMOUNT) throw new RangeError('amount out of range')
  return v
}

/** Base units as a text in NEB. @param {bigint} units */
export function formatAmount(units) {
  if (typeof units !== 'bigint' || units < 0n) throw new TypeError('base units are a positive bigint')
  const fraction = (units % COIN).toString().padStart(8, '0').replace(/0+$/, '')
  return `${units / COIN}${fraction && '.' + fraction}`
}

export const lockId = (/** @type {Lock} */ l) => `${l.type}:${hex(l.data)}`

/** @param {Utxo[]} inputs @param {{ amount: bigint, lock: Lock }[]} outputs @param {Uint8Array[]} [witnesses] */
function encode(inputs, outputs, witnesses) {
  return concat(
    Uint8Array.of(1),
    varint(inputs.length),
    ...inputs.flatMap((u, i) => [unhex(u.txid, 32), le(u.index, 4), ...(witnesses ? [varint(witnesses[i].length), witnesses[i]] : [])]),
    varint(outputs.length),
    ...outputs.flatMap((o) => [le(o.amount, 8), Uint8Array.of(o.lock.type), o.lock.data]),
  )
}

/** Largest outputs first, equal amounts in outpoint order. @param {Utxo[]} utxos @param {bigint} target @param {bigint} fee */
function select(utxos, target, fee) {
  const sorted = [...utxos].sort((a, b) => (a.amount !== b.amount ? (a.amount < b.amount ? 1 : -1) : a.txid !== b.txid ? (a.txid < b.txid ? -1 : 1) : a.index - b.index))
  const inputs = []
  let total = 0n
  for (const u of sorted) {
    inputs.push(u)
    total += u.amount
    if (total < target + fee) continue
    if (inputs.length > MAX_INPUTS) throw new RangeError('this payment needs more than 255 outputs: send a smaller amount')
    const change = total - target - fee
    return change < DUST ? { inputs, fee: fee + change, change: 0n } : { inputs, fee, change }
  }
  throw new RangeError(`not enough NEB: ${formatAmount(total)} can be spent, ${formatAmount(target + fee)} needed with the fee`)
}

/**
 * Builds and signs a transaction. Nothing is read from a node here.
 * @param {object} p
 * @param {import('./keys.js').Key[]} p.keys
 * @param {Utxo[]} p.utxos the outputs that may be spent
 * @param {{ lock: Lock, amount: bigint }[]} p.payments
 * @param {Lock} p.change where the change goes
 * @param {(lock: Lock) => LockState} [p.state] the state of a lock at the tip
 * @param {number} [p.height]
 * @returns {Payment}
 */
export function buildPayment({ keys, utxos, payments, change, state = () => null, height = 0 }) {
  if (!payments.length || payments.length >= MAX_OUTPUTS) throw new RangeError('a payment has 1 to 254 recipients')
  if (payments.some((p) => typeof p.amount !== 'bigint' || p.amount <= 0n)) throw new RangeError('an amount must be above zero')
  const target = payments.reduce((n, p) => n + p.amount, 0n)
  if (target > MAX_AMOUNT) throw new RangeError('amount out of range')

  /** The key that signs for a lock, and whether it signs as the post-quantum pair. @param {Lock} lock */
  const plan = (lock) => {
    const s = state(lock)
    const key = keys.find((k) => lockId(lock) === (lock.type === KEYED ? lockId({ type: KEYED, data: k.commitment }) : lockId(k.single)))
    if (!key) throw new Error('none of the keys spends this output')
    if (s && 'closed' in s) throw new Error(`the address ${key.classicAddress} is closed and has no key yet`)
    const current = s ? s.key : lock.type === KEYED ? hex(lock.data) : null
    if (current !== null && current !== hex(key.commitment)) throw new Error('another key took over this address')
    return { key, pair: current !== null }
  }

  let fee = FEE
  // a higher fee can take one more input, which makes the transaction larger: the size settles in a few rounds
  for (let round = 0; round < 8; round++) {
    const picked = select(utxos, target, fee)
    const { inputs } = picked
    const outputs = payments.map(({ amount, lock }) => ({ amount, lock }))
    if (picked.change > 0n) outputs.push({ amount: picked.change, lock: change })
    const ids = inputs.map((u) => lockId(u.lock))
    const plans = inputs.map((u) => plan(u.lock))
    // one signature covers all the inputs of a post-quantum lock: the witness of the later ones is empty
    const covered = plans.map((p, i) => p.pair && ids.indexOf(ids[i]) < i)
    const size = plans.reduce(
      (n, p, i) => n + (covered[i] ? 0 : p.pair ? 2 + 2 + PAIR_KEY_BYTES + PAIR_SIGNATURE_BYTES : 96),
      encode(inputs, outputs, inputs.map(() => NO_WITNESS)).length,
    )
    if (size > MAX_TX_BYTES) throw new RangeError('this payment spends too many outputs for one transaction: send a smaller amount')
    if (picked.fee < BigInt(size)) {
      fee = BigInt(size)
      continue
    }
    const chain = unhex(keys[0].chainId, 32)
    const txid = tagged('txid', encode(inputs, outputs))
    const witnesses = inputs.map(({ amount, lock }, i) => {
      if (covered[i]) return NO_WITNESS
      const { key, pair } = plans[i]
      if (!pair) return key.signSingle(tagged('sighash', chain, txid, le(i, 4), le(amount, 8), Uint8Array.of(lock.type), lock.data))
      const total = inputs.reduce((n, u, j) => (ids[j] === ids[i] ? n + u.amount : n), 0n)
      return key.signPair(tagged('auth', chain, txid, Uint8Array.of(3, lock.type), lock.data, le(total, 16)))
    })
    return { txid: hex(txid), hex: hex(encode(inputs, outputs, witnesses)), fee: picked.fee, change: picked.change, height }
  }
  throw new Error('the fee of the payment did not settle')
}
