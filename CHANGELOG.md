# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2027-01-01

JavaScript package, in `js/`:

- For Node.js 24.6 or later, with no dependencies. `Key` creates a post-quantum
  address and a classic one from one secret, the same two as `neb-wallet`. `Client` reads balances, signs and sends
  payments, and gives the payments that each block makes to your addresses.

Python package, `neb_sdk`:

- `Client.fetch` reads the models of the newest block from one or more nodes and waits for the next block, which
  commits to them. The client stops when the nodes disagree.
- `Models.verify` checks the weights against that commitment: the hash in the coinbase, the Merkle branch of the
  coinbase and the block header (`spec/combined-ticket.md` section 11 in `neb`).
- `Models.verify_work` recomputes the proof of work of the committing block with the network's dataset file: the
  ticket on these weights, the difficulty rule (ASERT), the rule for late blocks and the median time rule.
- `predict` runs a model on 784 input values and returns a receipt that anyone with the same models file recomputes
  bit for bit with `check_receipt`.
- `views` turns a folded light curve into the 784 input values of the models.
- `c_header` and `python -m neb_sdk header` write one model as a C header with its forward pass, in C99 with no
  allocation and no floating point. `examples/esp32/neb_esp32` runs it on ESP32 boards over the serial port.
