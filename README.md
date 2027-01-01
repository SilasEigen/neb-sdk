# neb-sdk

Build on [NEB](https://github.com/SilasEigen/neb). The SDK has two packages:

- [`js/`](https://github.com/SilasEigen/neb-sdk/blob/main/js/README.md), for payments in JavaScript: create post-quantum addresses, read balances, send NEB and watch for incoming payments.
- `neb_sdk`, for the models in Python: check the weights that the chain trains against its blocks, run them, and export them to C.

The rest of this page covers the Python package. It reads the weights from a node, checks them against the block that commits to them, runs them, and gives a receipt for each answer.

It needs Python 3.9 or later and nothing outside the standard library.

## What it checks

Every NEB block from height 30420 on names, in its coinbase, the hash of the models it was mined on. The block header covers the coinbase, so the block's proof of work covers that hash ([spec/combined-ticket.md](https://github.com/SilasEigen/neb/blob/main/spec/combined-ticket.md), section 11).

`neb-sdk` takes both models' weights (13,000 bytes each), the next block's header, its coinbase and a Merkle branch. It hashes the weights and compares the result with the hash in the coinbase. If one bit of a weight differs, the check fails.

With the network's dataset file (`neb-datasets.bin`, 16 MB, an asset of every [`neb` release](https://github.com/SilasEigen/neb/releases)), it also recomputes that block's proof of work. It evaluates the block's ticket on these weights and compares it with the target that the difficulty rule gives for the block's height and its parent's time. Forged weights then cost the work of a block at that difficulty.

The work check covers one block. To know which chain has the most work, the package asks the nodes you name. Name several nodes run by different people. The client stops when they disagree.

## Install

```
pip install neb-sdk
```

Or install the wheel of a [release](https://github.com/SilasEigen/neb-sdk/releases), after you check its signature (see below).

## Use

```python
from neb_sdk import Client, predict, views

client = Client(["https://neuralenginebyte.org/rpc"])
models = client.fetch()          # waits for the next block, about a minute
commitment = models.verify()     # raises ProofError if the block does not commit to these weights

open("models.json", "w").write(models.to_json())
```

`fetch` reads the newest block's models, then waits for the block after it, which carries the commitment. The saved file holds the weights and the proof, about 55 KB. Anyone can check it later, offline:

```python
from neb_sdk import Models

models = Models.from_json(open("models.json").read())
c = models.verify()
print(c.height - 1, c.model_block_id.hex(), c.block_id.hex())
```

With the dataset file, recompute the proof of work of the block that carries the commitment:

```python
from neb_sdk import Datasets

work = models.verify_work(Datasets.load("neb-datasets.bin", models.network))
print(hex(work.bits))    # the difficulty of the block
print(work.attempts)     # the attempts a block costs at that difficulty
```

`Datasets.load` refuses a file whose SHA-256 is not the one of the network. The check takes under a second.

To confirm that the block is still on the chain, ask nodes (`client.on_chain(c.block_id, c.height)`) or look up the block ID in the [explorer](https://neuralenginebyte.org/#/explorer).

## Run a model

Both models are the KEP1 network of [spec/nebhash-v2.md](https://github.com/SilasEigen/neb/blob/main/spec/nebhash-v2.md): 26,000 weights of 4 bits. The input is 784 values in 0..7, a global view (583 values) and a local view (201 values) of a folded light curve.

| slot | trained on | label 1 | label 0 |
|---|---|---|---|
| 0 | Kepler transit signals | planet candidate | false positive |
| 1 | TESS signals of Astronet-Triage-v2 | eclipse | junk |

```python
x = views(time, flux, period, t0, duration_hours)   # 784 values from a detrended light curve
receipt = predict(models, 1, x)
```

A receipt:

```json
{
 "network": "mainnet",
 "height": 44917,
 "block": "68e3ddca0e5d5447fb913127002cef268bfc2ad5c1f6a2e3dc3519ccef08780e",
 "committed_in": "ed81bdfd52e36ffd72c3b6b9507b731df108a888b779487576158b64d9dcca4f",
 "state_hash": "1bb611bee2febd72f78de1012352857c9727377dc41b217c64b35066f02fd19a",
 "slot": 1,
 "weights_hash": "c535221e4ede68b511ce003b72235aebad990512c0956d1e2aa4b0d67ee7c360",
 "input_hash": "22b3fb223cd907006aa65ab53ec9d6c8a286c8163ef54c70e2fc2263cbde7e5c",
 "outputs": [306, -375],
 "label": 0
}
```

The model computes on integers, so the same weights and the same 784 values give the same outputs on every machine. Someone who holds `models.json` and the input recomputes the receipt with `check_receipt(receipt, models, x)` in about 0.1 s.

`views` uses floating point, and two machines can round a light curve differently, so the receipt hashes the 784 integer values and leaves the light curve out.

The models classify a dip that a search has already found. They will not find one in a raw light curve. Both were trained on space photometry from Kepler and TESS.

## Run a model on a microcontroller

`header` writes one model as a C header: its 13,000 bytes of weights, the hashes that tie them to the block, and the forward pass. The code is C99 with no allocation and no floating point. It keeps about 2.5 KB on the stack and gives the same outputs as `predict`, bit for bit.

```
python -m neb_sdk header models.json --slot 1 --out neb_model.h
```

```c
#include "neb_model.h"

int32_t out[2];
int label = neb_forward(x, out);   // x: 784 values in 0..7; the label is -1 if a value is above 7
```

[`examples/esp32/neb_esp32`](https://github.com/SilasEigen/neb-sdk/tree/main/examples/esp32/neb_esp32) is an Arduino sketch for ESP32 boards. It reads a line of 784 digits from the serial port and prints the receipt without `input_hash`, since the board has no BLAKE3. Whoever holds the input adds it. The sketch builds with the Arduino ESP32 core 3.3, for ESP32 and ESP32-S3.

`header` checks the models file against its block before it writes, and the board runs what you flash without checking it again.

## Command line

```
python -m neb_sdk fetch --node https://neuralenginebyte.org/rpc --out models.json
python -m neb_sdk verify models.json --dataset neb-datasets.bin --node https://neuralenginebyte.org/rpc
python -m neb_sdk predict models.json --slot 1 --input x.json
python -m neb_sdk header models.json --slot 1 --out neb_model.h
```

## Tests

```
python -m unittest discover -s tests
```

The tests check the hash function against the published BLAKE3 values, the forward pass against outputs of the chain's Python oracle (`pow/oracle/nebhash2_oracle.py` in `neb` at commit `d9df148`), and a proof taken from mainnet block 44918. They also check the gradient and the difficulty rule against the chain's vector files. With a C compiler on the path, they build the header for both models and compare its outputs with the Python forward pass. They run offline. With `NEB_DATASETS` set to the path of the dataset file, they recompute the proof of work of that block.

## Verify a release

Each release has the Python wheel, its source archive and the JavaScript package (`.tgz`), a `SHA256SUMS` file signed with the NEB release key (`SHA256SUMS.asc`), and a detached signature for each package (`.sig`). It's the key that signs the [`neb` releases](https://github.com/SilasEigen/neb/releases). The public key is the release asset `release-key.asc`, fingerprint `EBF3 A9A0 37BC D121 0464  2A30 D7FC 5241 9E25 BBC4`.

```bash
gpg --import release-key.asc
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum -c SHA256SUMS
pip install neb_sdk-0.1.0-py3-none-any.whl   # Python
npm install ./neb-sdk-0.1.0.tgz              # JavaScript
```

Changes are listed in [CHANGELOG.md](https://github.com/SilasEigen/neb-sdk/blob/main/CHANGELOG.md).

## License

Apache-2.0.
