// No network: published hash values, and payments that neb-wallet 1.2.0 built and signed (payments.json).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inspect } from 'node:util'
import { blake3, deriveKey } from '../src/blake3.js'
import { hex, unhex } from '../src/bytes.js'
import { Key, MAINNET, buildPayment, decodeAddress, encodeAddress, formatAmount, parseAmount, readBlock } from '../src/index.js'

const cases = JSON.parse(readFileSync(new URL('payments.json', import.meta.url), 'utf8'))
const keysOf = (c) => c.secrets.map((s) => Key.fromSecret(s, { name: 'test', chainId: c.chain }))
const payment = (c, keys = keysOf(c)) =>
  buildPayment({
    keys,
    utxos: c.utxos.map((u) => ({ txid: u.txid, index: u.index, amount: BigInt(u.amount), lock: { type: u.locktype, data: unhex(u.lock) }, height: 1, coinbase: false })),
    payments: c.payments.map((p) => ({ lock: decodeAddress(p.to), amount: BigInt(p.amount) })),
    change: decodeAddress(c.addresses[0]),
  })

test('BLAKE3 gives the published values', () => {
  const data = Uint8Array.from({ length: 102400 }, (_, i) => i % 251)
  const want = {
    0: 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262',
    1: '2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213',
    1024: '42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7',
    1025: 'd00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444',
    102400: 'bc3e3d41a1146b069abffad3c0d44860cf664390afce4d9661f7902e7943e085',
  }
  for (const [n, h] of Object.entries(want)) assert.equal(hex(blake3(data.subarray(0, Number(n)))), h)
  assert.equal(hex(deriveKey('BLAKE3 2019-12-27 16:29:52 test vectors context', new Uint8Array(0))), '2cc39783c223154fea8dfb7c1b1660f2ac2dcbd1c1de8277b0b0dd39b7e50d7d')
})

test('a secret has the two addresses that neb-wallet gives it', () => {
  for (const c of cases) assert.deepEqual(keysOf(c).map((k) => [k.address, k.classicAddress]), c.secrets.map((_, i) => [c.pq[i], c.addresses[i]]))
})

test('a payment is the one of neb-wallet', () => {
  let same = 0
  for (const c of cases) {
    const p = payment(c)
    assert.deepEqual([p.txid, p.fee, p.change, p.hex.length / 2], [c.txid, BigInt(c.fee), BigInt(c.change), c.size])
    // Ed25519 signatures are deterministic: with classic addresses alone every byte agrees
    if (c.hex) same += assert.equal(p.hex, c.hex) ?? 1
  }
  assert.ok(same >= 15 && same < cases.length)
})

test('addresses', () => {
  for (const c of cases)
    for (const p of c.payments) {
      const lock = decodeAddress(p.to)
      assert.equal(hex(lock.data), p.lock)
      assert.equal(encodeAddress(lock), p.to)
      assert.deepEqual(decodeAddress(p.to.toUpperCase()), lock)
      // one wrong character anywhere is refused
      for (let i = 4; i < p.to.length; i += 7) assert.throws(() => decodeAddress(p.to.slice(0, i) + (p.to[i] === 'q' ? 'p' : 'q') + p.to.slice(i + 1)), TypeError)
    }
  for (const bad of ['', 'neb1', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', ` ${cases[0].addresses[0]}`, 'N' + cases[0].addresses[0].slice(1), null]) assert.throws(() => decodeAddress(/** @type {any} */ (bad)), TypeError)
})

test('amounts', () => {
  for (const [text, units] of /** @type {[string, bigint][]} */ ([['1', 100000000n], ['1.5', 150000000n], ['0.00000001', 1n], ['18030211.84', 1803021184000000n]])) {
    assert.equal(parseAmount(text), units)
    assert.equal(formatAmount(units), text)
  }
  for (const bad of ['', '.5', '1.', '-1', '1e3', '1,5', '0.000000001', ' 1', '999999999999', 1.5]) assert.throws(() => parseAmount(/** @type {any} */ (bad)))
})

test('a payment that cannot be made is refused', () => {
  const c = cases.find((c) => c.hex)
  assert.throws(() => payment({ ...c, payments: [{ to: c.addresses[0], amount: '99999999999999999' }] }), /not enough NEB/)
  assert.throws(() => payment({ ...c, payments: [{ to: c.addresses[0], amount: '0' }] }), /above zero/)
  assert.throws(() => payment({ ...c, payments: [] }), /recipients/)
  assert.throws(() => payment(c, [Key.generate()]), /none of the keys/)
})

test('a secret does not leak into logs', () => {
  const key = Key.generate()
  for (const text of [inspect(key, { depth: 9, showHidden: true }), inspect({ key }), JSON.stringify({ key }), String(key)]) assert.ok(!text.includes(key.secret()))
  assert.equal(Key.fromSecret(key.secret()).address, key.address)
  for (const bad of ['', 'zz'.repeat(32), '00'.repeat(31), undefined]) assert.throws(() => Key.fromSecret(/** @type {any} */ (bad)))
})

test('a real block: every transaction is read, and a changed byte is refused', () => {
  const raw = unhex(readFileSync(new URL('block.hex', import.meta.url), 'utf8').trim())
  const b = readBlock(raw)
  assert.equal(b.id, '00047531ddd06826a30e82347f5ffa8b4f3459dd963dd712996aa764634081a3')
  assert.ok(b.txs.length > 1 && b.txs[0].coinbase && !b.txs[1].coinbase)
  for (let i = 40; i < raw.length; i += 97) {
    const bad = Uint8Array.from(raw)
    bad[i] ^= 1
    let id = ''
    try {
      id = readBlock(bad).id
    } catch {}
    assert.notEqual(id, b.id)
  }
  assert.equal(MAINNET.chainId.length, 64)
})
