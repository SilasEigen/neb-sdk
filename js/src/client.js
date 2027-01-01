// Talks to one node over JSON-RPC: balances, payments, and the blocks that pay an address.
import { KEYED, SINGLE, decodeAddress, encodeAddress } from './address.js'
import { outpointsOf, readBlock } from './block.js'
import { hex, unhex } from './bytes.js'
import { Key } from './keys.js'
import { MAINNET } from './network.js'
import { buildPayment, lockId, parseAmount } from './tx.js'

/** @typedef {import('./tx.js').Utxo} Utxo */
/** @typedef {import('./tx.js').Payment} Payment */
/** @typedef {import('./address.js').Lock} Lock */
/** @typedef {{ to: string, amount: bigint | string }} Recipient an amount is a text in NEB ("1.5") or a bigint in base units */
/** @typedef {{ txid: string, index: number, address: string, amount: bigint, coinbase: boolean }} Received */

/** The node that serves the public explorer. */
export const PUBLIC_NODE = 'https://rpc.neuralenginebyte.org'
/** A node refuses a reorganization of more than 60 blocks, so a block under 60 others is final. */
export const FINAL = 61
/** Mined coins wait this many blocks. */
const COINBASE_MATURITY = 100
const PAGE = 1000
/** A payment just sent can take a moment to show in the list of pending transactions. */
const SEEN_AFTER = 30_000

/** The node answered with an error: the request was read and refused. */
export class RpcError extends Error {
  /** @param {string} method @param {number} code @param {string} message */
  constructor(method, code, message) {
    super(`${method}: ${message}`)
    this.name = 'RpcError'
    this.code = code
  }
}

/** @param {number} ms @param {AbortSignal} [signal] */
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const stop = () => (clearTimeout(timer), reject(signal?.reason))
    const timer = setTimeout(() => (signal?.removeEventListener('abort', stop), resolve(undefined)), ms)
    signal?.addEventListener('abort', stop, { once: true })
  })

export class Client {
  /** @type {Map<string, { txid: string, at: number }>} the outputs that our payments spend, until a block holds them */
  #spent = new Map()
  #turn = Promise.resolve()
  /** @type {Promise<void> | undefined} */
  #checked

  /**
   * @param {string} [url] the JSON-RPC address of a node. It tells you your balance and who paid you: for real money, run yours.
   * @param {{ network?: import('./network.js').Network, timeout?: number }} [options]
   */
  constructor(url = PUBLIC_NODE, { network = MAINNET, timeout = 30_000 } = {}) {
    this.url = url
    this.network = network
    this.timeout = timeout
  }

  /** One call to the node. @param {string} method @param {unknown[]} [params] @returns {Promise<any>} */
  async rpc(method, params = []) {
    const answer = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }),
      signal: AbortSignal.timeout(this.timeout),
    })
    const body = await answer.json().catch(() => null)
    if (body?.error) throw new RpcError(method, body.error.code, body.error.message)
    if (!answer.ok || !body || !('result' in body)) throw new Error(`${method}: the node answered HTTP ${answer.status}`)
    return body.result
  }

  /** Refuses a node of another network, once. */
  async #ready() {
    this.#checked ??= this.rpc('getinfo').then((info) => {
      if (info.chainid !== this.network.chainId) throw new Error(`the node is not on ${this.network.name}`)
    })
    try {
      await this.#checked
    } catch (e) {
      this.#checked = undefined
      throw e
    }
  }

  /** The height of the newest block. @returns {Promise<number>} */
  async height() {
    await this.#ready()
    return this.rpc('getblockcount')
  }

  /** @param {Lock} lock @returns {Promise<Utxo[]>} */
  async #outputs(lock) {
    /** @type {Utxo[]} */
    const all = []
    for (let after = /** @type {unknown[]} */ ([]); ; ) {
      const page = await this.rpc('getutxos', [hex(lock.data), PAGE, ...after])
      for (const u of page) {
        if (!/^[0-9a-f]{64}$/.test(u.txid) || !Number.isSafeInteger(u.amount) || u.amount <= 0 || !Number.isSafeInteger(u.index)) throw new Error('getutxos: bad output')
        if (u.locktype === lock.type) all.push({ txid: u.txid, index: u.index, amount: BigInt(u.amount), lock, height: u.height, coinbase: u.coinbase })
      }
      if (page.length < PAGE) return all
      const last = page[PAGE - 1]
      if (last.txid === after[0] && last.index === after[1]) throw new Error('getutxos: the pages do not advance')
      after = [last.txid, last.index]
    }
  }

  /** The unspent outputs of some locks, all read at the same height. @param {Lock[]} locks */
  async #read(locks) {
    for (let height = await this.height(), tries = 0; tries < 5; tries++) {
      const utxos = []
      for (const lock of locks) utxos.push(...(await this.#outputs(lock)))
      const now = await this.rpc('getblockcount')
      if (now === height) return { height, utxos: utxos.map((u) => ({ ...u, mature: !u.coinbase || height + 1 >= u.height + COINBASE_MATURITY })) }
      height = now
    }
    throw new Error('a block arrived during every read: try again')
  }

  /**
   * The balance of an address, or of both addresses of a key, in base units. Payments that no block holds yet are not
   * counted. `immature` is mined coins that wait for their 100 blocks.
   * @param {string | Key} who
   * @returns {Promise<{ spendable: bigint, immature: bigint, height: number }>}
   */
  async balance(who) {
    const { height, utxos } = await this.#read(who instanceof Key ? locksOf(who) : [decodeAddress(who)])
    const sum = (/** @type {boolean} */ mature) => utxos.reduce((n, u) => (u.mature === mature ? n + u.amount : n), 0n)
    return { spendable: sum(true), immature: sum(false), height }
  }

  /** What spends a lock now. @param {Lock} lock @returns {Promise<import('./tx.js').LockState>} */
  async #state(lock) {
    const s = await this.rpc('getlock', [lock.type, hex(lock.data)])
    if (s.state === 'open') return null
    if (s.state === 'closed') return { closed: true }
    if (s.state === 'key' && typeof s.key === 'string') return { key: s.key }
    throw new Error('getlock: unknown state')
  }

  /**
   * Builds and signs a payment without sending it. The change goes to the post-quantum address of the first key,
   * unless `change` names another address.
   * @param {Key | Key[]} from
   * @param {Recipient | Recipient[]} to
   * @param {{ change?: string }} [options]
   * @returns {Promise<Payment>}
   */
  async prepare(from, to, { change } = {}) {
    const keys = Array.isArray(from) ? from : [from]
    if (!keys.length || keys.some((k) => !(k instanceof Key) || k.chainId !== this.network.chainId)) throw new TypeError('a payment needs keys made for the network of this client')
    const payments = (Array.isArray(to) ? to : [to]).map(({ to, amount }) => {
      if (typeof amount !== 'string' && typeof amount !== 'bigint') throw new TypeError('an amount is a text in NEB ("1.5") or a bigint in base units')
      return { lock: decodeAddress(to), amount: typeof amount === 'string' ? parseAmount(amount) : amount }
    })
    const changeLock = decodeAddress(change ?? keys[0].address)
    await this.#ready()
    await this.#forget()
    const locks = new Map(keys.flatMap(locksOf).map((l) => [lockId(l), l]))
    const { height, utxos } = await this.#read([...locks.values()])
    const held = new Set(utxos.map((u) => lockId(u.lock)))
    const states = new Map()
    for (const [id, lock] of locks) if (held.has(id)) states.set(id, await this.#state(lock))
    // the coins of a closed address wait for its new key
    const ours = utxos.filter((u) => u.mature && !states.get(lockId(u.lock))?.closed)
    const free = ours.filter((u) => !this.#spent.has(`${u.txid}:${u.index}`))
    try {
      return buildPayment({ keys, payments, change: changeLock, height, state: (lock) => states.get(lockId(lock)) ?? null, utxos: free })
    } catch (e) {
      if (e instanceof RangeError && free.length < ours.length) e.message += ' (the rest is in a payment that waits for its block)'
      throw e
    }
  }

  /** Drops the outputs of sent payments that are no longer pending: a block holds them, or the node let them go. */
  async #forget() {
    if (!this.#spent.size) return
    const pending = new Set(await this.rpc('getrawmempool'))
    for (const [id, s] of this.#spent) if (!pending.has(s.txid) && Date.now() - s.at > SEEN_AFTER) this.#spent.delete(id)
  }

  /**
   * Hands a signed payment to the node. Sending the same payment again is safe: it has one txid and its coins move once.
   * Once a block holds it the node refuses it, with an RpcError.
   * @param {Pick<Payment, 'txid' | 'hex'>} payment
   * @returns {Promise<string>} the txid
   */
  async send(payment) {
    await this.#ready()
    const txid = await this.rpc('sendrawtransaction', [payment.hex])
    if (txid !== payment.txid) throw new Error('the node answered with another txid')
    for (const id of outpointsOf(unhex(payment.hex))) this.#spent.set(id, { txid: payment.txid, at: Date.now() })
    return payment.txid
  }

  /**
   * Prepares and sends a payment; payments of one client go one after the other. When the sending fails, the error
   * has the signed `payment`: send that one again, a new one could pay twice.
   * @param {Key | Key[]} from
   * @param {Recipient | Recipient[]} to
   * @param {{ change?: string }} [options]
   * @returns {Promise<Payment>}
   */
  pay(from, to, options) {
    const done = this.#turn.then(async () => {
      const payment = await this.prepare(from, to, options)
      try {
        await this.send(payment)
      } catch (e) {
        throw Object.assign(/** @type {Error} */ (e), { payment })
      }
      return payment
    })
    this.#turn = done.then(() => {}, () => {})
    return done
  }

  /** Every block from `from` on, once it has `confirmations`. @param {{ from?: number, confirmations?: number, poll?: number, signal?: AbortSignal }} o */
  async *#blocks({ from, confirmations = FINAL, poll = 10_000, signal }) {
    if (!Number.isInteger(confirmations) || confirmations < 1) throw new RangeError('confirmations is 1 or more')
    let tip = await this.height()
    let next = from ?? tip + 1
    if (!Number.isInteger(next) || next < 0) throw new RangeError('from is a block height')
    for (let parent = ''; ; next++) {
      while (tip < next + confirmations - 1) {
        await sleep(poll, signal)
        tip = await this.rpc('getblockcount')
      }
      signal?.throwIfAborted()
      const id = await this.rpc('getblockhash', [next])
      const block = readBlock(unhex(await this.rpc('getblock', [id])))
      if (block.id !== id) throw new Error('the node gave another block')
      if (parent && block.parent !== parent) throw new Error(`the chain changed below block ${next}: ${confirmations} confirmations were not enough`)
      parent = id
      yield { height: next, block }
    }
  }

  /**
   * Waits for blocks and gives, for each, the payments to `addresses`. Save `height` once you handled a block, and
   * start again from `height + 1`.
   * @param {string | string[] | Set<string>} addresses an address you add to the array or the Set counts from the next block on
   * @param {{ from?: number, confirmations?: number, poll?: number, signal?: AbortSignal }} [options] `from` is the next block by default, `confirmations` is 61: final
   * @returns {AsyncGenerator<{ height: number, id: string, time: number, payments: Received[] }, void, void>}
   */
  async *watch(addresses, options = {}) {
    const list = typeof addresses === 'string' ? [addresses] : addresses
    for (const a of list) decodeAddress(a)
    for await (const { height, block } of this.#blocks(options)) {
      const ours = new Set(Array.from(list, (a) => a.toLowerCase()))
      const payments = block.txs.flatMap(({ txid, coinbase, outputs }) =>
        outputs.flatMap(({ amount, lock }, index) => {
          const address = lock.type === SINGLE || lock.type === KEYED ? encodeAddress(lock) : ''
          return ours.has(address) ? [{ txid, index, address, amount, coinbase }] : []
        }),
      )
      yield { height, id: block.id, time: block.time, payments }
    }
  }

  /**
   * Waits until a payment has `confirmations` and gives its block.
   * @param {Payment} payment
   * @param {{ confirmations?: number, poll?: number, signal?: AbortSignal }} [options]
   */
  async wait(payment, options = {}) {
    for await (const { height, block } of this.#blocks({ ...options, from: payment.height + 1 })) {
      if (block.txs.some((t) => t.txid === payment.txid)) return { height, id: block.id }
    }
    throw new Error('unreachable')
  }
}

/** @param {Key} key @returns {Lock[]} */
const locksOf = (key) => [{ type: KEYED, data: key.commitment }, key.single]
