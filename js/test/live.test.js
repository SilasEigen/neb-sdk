// Payments on a private chain served by the code of the NEB node. NEB_PAYNET is the program built from paynet.rs, copied to
// node/crates/neb-wallet/examples/ of the neb repository; NEB_WALLET is the neb-wallet program. Skipped without them.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import { Client, Key, RpcError, parseAmount } from '../src/index.js'

const { NEB_PAYNET, NEB_WALLET } = process.env
const options = { skip: !NEB_PAYNET || !NEB_WALLET ? 'NEB_PAYNET or NEB_WALLET is not set' : false }
const poll = 20
let child, lines, url, network, miner, dir
const say = async (command) => {
  child.stdin.write(command + '\n')
  return (await lines.next()).value
}
const client = () => new Client(url, { network })
const key = () => Key.generate(network)
/** A key that holds `amount` on its post-quantum address. */
const funded = async (amount) => {
  const k = key()
  await client().pay(miner, { to: k.address, amount })
  await say('mine')
  return k
}

if (!options.skip)
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'neb-sdk-'))
    child = spawn(/** @type {string} */ (NEB_PAYNET), ['node'], { stdio: ['pipe', 'pipe', 'inherit'] })
    lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const [, address, chainId] = (await lines.next()).value.split(' ')
    url = address
    network = { name: 'private', chainId }
    miner = Key.fromSecret('09'.repeat(32), network)
  })
after(() => {
  child?.stdin.write('quit\n')
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('balance: mined coins wait 100 blocks', options, async () => {
  assert.deepEqual(await client().balance(miner), { spendable: parseAmount('57'), immature: parseAmount('57'), height: 101 })
  assert.equal((await client().balance(miner.classicAddress)).spendable, parseAmount('57'))
  assert.equal((await client().balance(miner.address)).spendable, 0n)
})

test('a payment to both kinds of address, seen by the one who is paid', options, async () => {
  const c = client(), shop = key(), friend = key()
  const from = (await c.height()) + 1
  const p = await c.pay(miner, [{ to: shop.address, amount: '5' }, { to: friend.classicAddress, amount: 25_000_000n }])
  assert.equal((await c.balance(shop)).spendable, 0n)
  await say('mine 3')
  const seen = []
  for await (const b of c.watch(new Set([shop.address, friend.classicAddress]), { from, confirmations: 2, poll })) {
    seen.push(...b.payments)
    if (b.height === from + 1) break
  }
  assert.deepEqual(seen.map((s) => [s.txid, s.address, s.amount]), [[p.txid, shop.address, 500000000n], [p.txid, friend.classicAddress, 25000000n]])
  assert.equal((await c.wait(p, { confirmations: 3, poll })).height, from)
  assert.equal((await c.balance(shop)).spendable, 500000000n)
})

test('coins of a post-quantum address are spent, next to classic ones', options, async () => {
  const c = client(), k = await funded('3'), other = key()
  await c.pay(miner, [{ to: k.classicAddress, amount: '2' }, { to: k.address, amount: '1' }])
  await say('mine')
  // three inputs, two locks: one signature of each kind, and the post-quantum one covers two inputs
  const p = await c.pay(k, { to: other.address, amount: '5.5' })
  await say('mine')
  assert.equal((await c.balance(other)).spendable, parseAmount('5.5'))
  assert.equal((await c.balance(k.address)).spendable, parseAmount('0.5') - p.fee)
})

test('payments made at the same time do not use the same coins', options, async () => {
  const c = client(), k = await funded('4'), to = key()
  await client().pay(miner, { to: k.address, amount: '4' })
  await say('mine')
  const [a, b] = await Promise.all([c.pay(k, { to: to.address, amount: '3' }), c.pay(k, { to: to.address, amount: '3' })])
  assert.notEqual(a.txid, b.txid)
  await assert.rejects(c.pay(k, { to: to.address, amount: '1' }), /waits for its block/)
  await say('mine')
  assert.equal((await c.balance(to)).spendable, parseAmount('6'))
  await c.pay(k, { to: to.address, amount: '1' })
  await say('mine')
})

test('a cut connection never pays twice', options, async () => {
  const k = await funded('10'), to = key(), c = client()
  const rpc = c.rpc.bind(c)
  c.rpc = async (method, params) => {
    const answer = await rpc(method, params)
    if (method === 'sendrawtransaction') throw new TypeError('fetch failed')
    return answer
  }
  const e = await c.pay(k, { to: to.address, amount: '2' }).then(() => assert.fail(), (e) => e)
  c.rpc = rpc
  assert.equal(await c.send(e.payment), e.payment.txid)
  assert.equal(await c.send(e.payment), e.payment.txid)
  await say('mine')
  assert.equal((await c.balance(to)).spendable, parseAmount('2'))
  await assert.rejects(c.send(e.payment), RpcError)
})

test('a changed payment and a node of another network are refused', options, async () => {
  const c = client(), k = await funded('2')
  const p = await c.prepare(k, { to: key().address, amount: '1' })
  for (const at of [-10, 200, 12000]) {
    const i = at < 0 ? p.hex.length + at : at
    await assert.rejects(c.send({ ...p, hex: p.hex.slice(0, i) + (p.hex[i] === '0' ? '1' : '0') + p.hex.slice(i + 1) }))
  }
  await assert.rejects(new Client(url).balance(k.address), /not on mainnet/)
  await assert.rejects(new Client(url).prepare(k, { to: k.address, amount: '1' }), /keys made for the network/)
  await assert.rejects(c.prepare(k, { to: k.address, amount: /** @type {any} */ (1) }), TypeError)
})

test('many post-quantum addresses at once: a clear refusal above the size of a transaction', options, async () => {
  const c = client(), keys = Array.from({ length: 22 }, key), to = key()
  await c.pay(miner, keys.map((k) => ({ to: k.address, amount: '0.1' })))
  await say('mine')
  const p = await c.pay(keys, { to: to.address, amount: '1.75' })
  assert.ok(p.hex.length / 2 > 90_000 && p.fee >= BigInt(p.hex.length / 2))
  await say('mine')
  assert.equal((await c.balance(to)).spendable, parseAmount('1.75'))
  await c.pay(miner, keys.map((k) => ({ to: k.address, amount: '0.1' })))
  await say('mine')
  await assert.rejects(c.pay(keys, { to: to.address, amount: '2.1' }), /too many outputs/)
})

test('a reorganization', options, async () => {
  const c = client(), k = await funded('2'), to = key()
  await say('mine 5')
  const from = (await c.height()) + 1
  const p = await c.pay(k, { to: to.address, amount: '1' })
  await say('mine 2')
  const hasty = c.watch([to.address], { from, confirmations: 1, poll })
  assert.equal((await hasty.next()).value?.payments.length, 1)
  await say('reorg 2')
  await assert.rejects((async () => { for await (const _ of hasty); })(), /the chain changed below/)
  // with enough confirmations the payment of the lost block was never reported
  const patient = c.watch([to.address], { from, confirmations: 3, poll })
  assert.equal((await patient.next()).value?.payments.length, 0)
  await patient.return()
  assert.equal((await c.balance(to)).spendable, 0n)
  await c.send(p).catch(() => {})
  await say('mine')
  assert.equal((await c.balance(to)).spendable, parseAmount('1'))
})

test('a block is given once it has its confirmations, not before', options, async () => {
  const c = client(), from = (await c.height()) + 1
  let given = false
  const next = c.watch([miner.address], { from, confirmations: 4, poll }).next().then((r) => ((given = true), r))
  await say('mine 3')
  await new Promise((r) => setTimeout(r, 10 * poll))
  assert.equal(given, false)
  await say('mine')
  assert.equal((await next).value?.height, from)
})

test('watch stops when asked', options, async () => {
  const stop = new AbortController()
  const next = client().watch([key().address], { poll, signal: stop.signal }).next()
  setTimeout(() => stop.abort(), 100)
  await assert.rejects(next, { name: 'AbortError' })
})

test('the same secret in neb-wallet: same coins, and an address it upgraded is still spent here', options, async () => {
  const c = client(), k = key(), to = key()
  const file = join(dir, 'keys.txt')
  writeFileSync(file, k.secret() + '\n')
  const wallet = (...args) => execFileSync(/** @type {string} */ (NEB_WALLET), ['--wallet', file, '--rpc', url, ...args], { encoding: 'utf8' })
  assert.match(wallet('pq-address'), new RegExp(k.address))
  await c.pay(miner, [{ to: k.address, amount: '3' }, { to: k.classicAddress, amount: '4' }])
  await say('mine')
  assert.match(wallet('balance'), /\b7\b/)
  wallet('send', to.address, '1.5')
  await say('mine')
  assert.equal((await c.balance(to)).spendable, parseAmount('1.5'))
  await client().pay(miner, { to: k.classicAddress, amount: '4' })
  await say('mine')
  wallet('close')
  await say('mine')
  const closed = c.prepare(k, { to: to.address, amount: '6' })
  await assert.rejects(closed, /not enough NEB/)
  await say('mine 100')
  wallet('attach', '--key-on-this-network-only')
  await say('mine')
  const all = (await c.balance(k.classicAddress)).spendable
  await c.pay(k, { to: to.address, amount: '6' })
  await say('mine')
  assert.ok((await c.balance(k.classicAddress)).spendable < all)
  assert.equal((await c.balance(to)).spendable, parseAmount('7.5'))
})
