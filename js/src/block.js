// Reads a block and checks that its header commits to what it holds (spec/node.md sections 4 and 5).
import { blake3 } from './blake3.js'
import { Reader, concat, hex, le, tagged } from './bytes.js'

/** @typedef {{ amount: bigint, lock: import('./address.js').Lock }} Output */
/** @typedef {{ txid: string, coinbase: boolean, outputs: Output[] }} Tx */
/** @typedef {{ id: string, parent: string, time: number, txs: Tx[] }} Block */

const COINBASE = '00'.repeat(32) + 'ffffffff'

/** @param {Reader} r */
function readTx(r) {
  const start = r.at
  const bare = [r.take(1)]
  let mark = r.at
  const nIn = r.varint()
  bare.push(r.data.subarray(mark, r.at))
  let coinbase = false
  for (let i = 0; i < nIn; i++) {
    const outpoint = r.take(36)
    bare.push(outpoint)
    coinbase = nIn === 1 && hex(outpoint) === COINBASE
    r.take(r.varint())
  }
  mark = r.at
  const nOut = r.varint()
  const outputs = []
  for (let i = 0; i < nOut; i++) outputs.push({ amount: r.uint(8), lock: { type: r.take(1)[0], data: Uint8Array.from(r.take(32)) } })
  bare.push(r.data.subarray(mark, r.at))
  const raw = r.data.subarray(start, r.at)
  // the witnesses are left out of a txid, except that of a coinbase
  return { leaf: tagged('leaf', blake3(raw)), tx: { txid: hex(tagged('txid', coinbase ? raw : concat(...bare))), coinbase, outputs } }
}

/** @param {Uint8Array} raw @returns {Block} */
export function readBlock(raw) {
  const r = new Reader(raw)
  const header = r.take(80)
  const count = r.varint()
  const read = []
  for (let i = 0; i < count; i++) read.push(readTx(r))
  const shares = r.take(40 * r.varint())
  if (r.at !== raw.length || count === 0) throw new Error('not a block')
  let level = read.map((t) => t.leaf)
  while (level.length > 1) {
    const next = []
    // an odd node is promoted unchanged
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? tagged('node', level[i], level[i + 1]) : level[i])
    level = next
  }
  const root = tagged('body', le(count, 4), level[0], blake3(shares))
  if (hex(root) !== hex(header.subarray(36, 68))) throw new Error('the header of the block does not commit to its transactions')
  return { id: hex(blake3(header)), parent: hex(header.subarray(4, 36)), time: Number(new Reader(header.subarray(68)).uint(4)), txs: read.map((t) => t.tx) }
}

/** The outputs that a transaction spends, as "txid:index". @param {Uint8Array} raw */
export function outpointsOf(raw) {
  const r = new Reader(raw)
  r.take(1)
  return Array.from({ length: r.varint() }, () => {
    const id = `${hex(r.take(32))}:${r.uint(4)}`
    r.take(r.varint())
    return id
  })
}
