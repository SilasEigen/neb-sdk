# neb-sdk for JavaScript

Create NEB addresses, read balances, send payments and watch for incoming ones, from a Node.js program: a shop, a bot, a game server, an exchange. Addresses are post-quantum by default.

It needs Node.js 24.6 or later and has no dependencies. Types for TypeScript are included.

## Install

```
git clone https://github.com/SilasEigen/neb-sdk
npm install ./neb-sdk/js
```

## Create an address

```js
import { Key } from 'neb-sdk'

const key = Key.generate()
console.log(key.address)     // neb1q..., post-quantum
const secret = key.secret()  // 64 hexadecimal characters: store them like a password
```

Load the key again with `Key.fromSecret(secret)`. Anyone who has the secret can spend the coins. `console.log(key)` and `JSON.stringify(key)` show the address and leave the secret out.

## Read a balance

```js
import { Client, formatAmount } from 'neb-sdk'

const neb = new Client()
const { spendable, immature } = await neb.balance(key)
console.log(formatAmount(spendable), 'NEB')
```

`balance` takes a key or any address. Amounts are `bigint` in base units, 100,000,000 to one NEB. `immature` is mined coins that haven't reached 100 blocks yet.

## Send a payment

```js
const payment = await neb.pay(key, { to: 'neb1...', amount: '1.5' })
await neb.wait(payment, { confirmations: 1 })
console.log(payment.txid)
```

An amount is a string in NEB or a `bigint` in base units. JavaScript numbers are refused because they round. Pass an array of `{ to, amount }` to pay up to 254 recipients in one transaction. The fee is 0.0001 NEB, or one base unit per byte if the transaction is larger than 10,000 bytes.

The change comes back to your post-quantum address, and you can spend it once a block holds the payment. A program that sends many payments in a row should group them or keep several outputs.

If the connection drops while sending, the error carries the signed payment. Send that same payment again:

```js
try {
  await neb.pay(key, order)
} catch (e) {
  if (!e.payment) throw e      // nothing was signed or sent
  await neb.send(e.payment)    // same transaction, so it can't pay twice
}
```

Don't call `pay` again after such an error: that builds a new transaction, and both could go through. To survive a crash as well, sign and send in two steps, and save the payment in between:

```js
const { txid, hex } = await neb.prepare(key, order)
save({ txid, hex })          // your database
await neb.send({ txid, hex })
```

## Get paid

Give each order its own address, then read the blocks:

```js
const addresses = new Set([order.address])   // add to it while the loop runs

for await (const block of neb.watch(addresses, { from: lastHeight + 1 })) {
  for (const p of block.payments) console.log(p.address, formatAmount(p.amount), p.txid)
  lastHeight = block.height                  // save it, and start from here next time
}
```

`watch` gives you every block, including those with no payment for you, so the height you save is always current. Each block arrives once it has 61 confirmations, about an hour. Nodes refuse to reorganize more than 60 blocks, so such a block is final. Set `confirmations` lower for small amounts, and pass a `signal` to stop.

## Post-quantum and classic addresses

One secret gives two addresses, the same two that `neb-wallet` derives from it.

| | `key.address` | `key.classicAddress` |
|---|---|---|
| length | 63 characters | 62 characters |
| signed with | Ed25519 and ML-DSA-65 together | Ed25519 |
| size of a signature with its key | about 5,400 bytes | 96 bytes |

`balance` and `pay` use the coins of both. The rules are in [spec/pq-locks.md](https://github.com/SilasEigen/neb/blob/main/spec/pq-locks.md).

Coins on many different post-quantum addresses take room: one transaction spends about 18 such addresses. Coins on the same address share one signature.

You can pay an SLH-DSA address. This package doesn't create them or spend from them.

## Choose a node

`new Client()` uses the public node. It tells you your balance and who paid you, so run [your own node](https://github.com/SilasEigen/neb) when real money depends on the answer:

```js
const neb = new Client('http://127.0.0.1:8432')
```

Keys and signatures stay in your program. A node can't change the recipient, the amount or the fee of a payment you signed, and the client refuses a node on another network.

Run the package on a server. The public node doesn't accept calls from web pages on other sites.

## Errors

`RpcError` means the node read the request and refused it. A `RangeError` is a payment that can't be made: not enough NEB, or too many outputs for one transaction. Any other error is a bad argument or a connection problem.

## Tests

```
node --test
```

The tests compare keys and 34 signed payments with those of `neb-wallet` 1.2.0, and read a real mainnet block. They run offline. The secrets in `test/payments.json` exist for these tests alone.

The tests in `test/live.test.js` pay on a private chain and need two programs from the `neb` repository. Copy `test/paynet.rs` to `node/crates/neb-wallet/examples/`, build it with `cargo build -p neb-wallet --example paynet --bin neb-wallet`, then set `NEB_PAYNET` and `NEB_WALLET` to the two files.

## License

Apache-2.0.
