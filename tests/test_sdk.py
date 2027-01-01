"""python -m unittest discover -s tests"""
import json
import os
import random
import shutil
import subprocess
import tempfile
import unittest

from neb_sdk import Datasets, Models, ProofError, c_header, check_receipt, predict, views
from neb_sdk import chain, model, pow
from neb_sdk.blake3 import blake3

HERE = os.path.dirname(os.path.abspath(__file__))


def fixture():
    with open(os.path.join(HERE, "mainnet-44917.json"), encoding="ascii") as fh:
        return Models.from_json(fh.read())


class Blake3(unittest.TestCase):
    def test_published_values(self):
        self.assertEqual(blake3(b"").hex(), "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262")
        # the official test input: bytes i mod 251
        data = bytes(i % 251 for i in range(102400))
        want = {1: "2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213",
                1024: "42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7",
                1025: "d00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444",
                102400: "bc3e3d41a1146b069abffad3c0d44860cf664390afce4d9661f7902e7943e085"}
        for n, h in want.items():
            self.assertEqual(blake3(data[:n]).hex(), h, n)


class Kep1(unittest.TestCase):
    def test_vectors_of_the_chain_oracle(self):
        with open(os.path.join(HERE, "kep1_vectors.json"), encoding="ascii") as fh:
            vectors = json.load(fh)
        for v in vectors:
            packed = bytes.fromhex(v["weights"])
            self.assertEqual(model.weights_hash(packed).hex(), v["weights_hash"])
            self.assertEqual(list(model.forward(model.unpack(packed), [int(c) for c in v["input"]])), v["outputs"])

    def test_pack_is_the_inverse_of_unpack(self):
        rnd = random.Random(1)
        for _ in range(20):
            packed = rnd.randbytes(model.PACKED_SIZE)
            self.assertEqual(model.pack(model.unpack(packed)), packed)

    def test_refuses_bad_inputs(self):
        w = [0] * model.N_WEIGHTS
        self.assertRaises(ValueError, model.forward, w, [0] * 783)
        self.assertRaises(ValueError, model.forward, w, [8] + [0] * 783)
        self.assertRaises(ValueError, model.unpack, bytes(10))


class Merkle(unittest.TestCase):
    def test_branch_of_leaf_0_folds_to_the_root(self):
        rnd = random.Random(2)
        for count in range(1, 70):
            leaves = [rnd.randbytes(32) for _ in range(count)]
            branch = chain.first_branch(leaves)
            self.assertEqual(len(branch), chain.branch_length(count))
            acc = leaves[0]
            for sibling in branch:
                acc = chain.node(acc, sibling)
            self.assertEqual(acc, chain.merkle_root(leaves))

    def test_varint(self):
        for v in (0, 1, 0xFC, 0xFD, 0xFFFF, 0x10000, 0xFFFFFFFF, 0x100000000):
            r = chain._Reader(chain.encode_varint(v))
            self.assertEqual(r.varint(), v)
        for bad in (b"\xfd\x01\x00", b"\xfe\x01\x00\x00\x00", b"\xff" + bytes(8), b"\xfd\x01"):
            self.assertRaises(ProofError, chain._Reader(bad).varint)


class Mainnet(unittest.TestCase):
    def test_block_44918_commits_to_the_models_of_block_44917(self):
        c = fixture().verify()
        self.assertEqual(c.height, 44918)
        self.assertEqual(c.block_id.hex(), "ed81bdfd52e36ffd72c3b6b9507b731df108a888b779487576158b64d9dcca4f")
        self.assertEqual(c.model_block_id.hex(), "68e3ddca0e5d5447fb913127002cef268bfc2ad5c1f6a2e3dc3519ccef08780e")

    def test_json_round_trip(self):
        m = fixture()
        self.assertEqual(Models.from_json(m.to_json()), m)

    def test_any_changed_byte_is_refused(self):
        m = fixture()
        rnd = random.Random(3)

        def flip(b):
            i = rnd.randrange(len(b))
            return b[:i] + bytes([b[i] ^ (1 << rnd.randrange(8))]) + b[i + 1:]

        p = m.proof
        for _ in range(8):
            changed = [
                Models(m.network, (flip(m.weights[0]), m.weights[1]), p),
                Models(m.network, (m.weights[0], flip(m.weights[1])), p),
                Models(m.network, (m.weights[1], m.weights[0]), p),
                Models(m.network, m.weights[:1], p),
                Models(m.network, m.weights, chain.Proof(p.header, flip(p.coinbase), p.branch, p.tx_count, p.shares_root)),
                Models(m.network, m.weights, chain.Proof(p.header, p.coinbase, p.branch, p.tx_count, flip(p.shares_root))),
                Models(m.network, m.weights, chain.Proof(p.header, p.coinbase, p.branch, p.tx_count + 1, p.shares_root)),
                Models(m.network, m.weights, chain.Proof(p.header, p.coinbase, p.branch + (bytes(32),), p.tx_count, p.shares_root)),
                Models(m.network, m.weights, chain.Proof(p.header[:36] + flip(p.header[36:68]) + p.header[68:], p.coinbase, p.branch, p.tx_count, p.shares_root)),
            ]
            for bad in changed:
                self.assertRaises(ProofError, bad.verify)

    def test_a_changed_header_is_another_block(self):
        # the proof holds for the header it carries: the caller checks that this block id is on the chain
        m = fixture()
        p = m.proof
        other = chain.Proof(p.header[:75] + bytes([p.header[75] ^ 1]) + p.header[76:], p.coinbase, p.branch, p.tx_count, p.shares_root)
        self.assertNotEqual(Models(m.network, m.weights, other).verify().block_id, m.verify().block_id)

    def test_a_block_below_the_commitment_height_proves_nothing(self):
        m = fixture()
        later = chain.Network("x", m.network.genesis_id, 44919, 2)
        self.assertRaises(ProofError, Models(later, m.weights, m.proof).verify)

    def test_receipt(self):
        m = fixture()
        x = [3] * 300 + [0] * 283 + [7] * 201
        r = predict(m, 1, x)
        self.assertEqual(r["outputs"], [306, -375])
        self.assertEqual(r["height"], 44917)
        check_receipt(r, m, x)
        self.assertRaises(ProofError, check_receipt, dict(r, outputs=[306, -374]), m, x)
        self.assertRaises(ProofError, check_receipt, r, m, [4] + x[1:])


class LightCurve(unittest.TestCase):
    def test_a_box_dip_fills_both_views(self):
        period, t0, dur_h = 3.0, 1.0, 3.0
        t = [i * 0.01 for i in range(3000)]
        f = [-0.01 if abs((x - t0 + period / 2) % period - period / 2) < dur_h / 48 else 0.0 for x in t]
        x = views(t, f, period, t0, dur_h)
        self.assertEqual(len(x), 784)
        self.assertEqual(max(x), 7)
        self.assertEqual(x[583 + 100], 7)  # the middle of the local view
        self.assertEqual(x[583], 0)  # its edge, outside the dip
        self.assertEqual(x[0], 0)


class Work(unittest.TestCase):
    def test_share_vectors_of_the_chain(self):
        # vectors/nebhash2.txt of the NEB repository: KEP1, the initial state of the zero seed, shares 0 and 1 of step 0
        rows = [("c904bc03b52554035df36f03cd196903fced9e03111b9803c3a3980380a9a603",
                 "62e9520e82d11479d309864729776e4b57e97d06d1e6a82224086116e276e134",
                 [1506, 1781, 1757, 1126, 626, 572, 308, 1216, 1434, 1058, 388, 1830, 225, 323, 266, 801]),
                ("c12ef502a10309039088f802ff120a03a2b22e0379d50803b2dc340314390703",
                 "8a31fab87a13b665e98781580c937a577dd0fa704a86ef3b83f02d391f45e234",
                 [1093, 517, 800, 619, 1977, 323, 1088, 1885, 44, 1663, 64, 313, 1665, 607, 211, 1806])]
        stream = pow.chacha8(blake3(b"neb-model-init" + bytes(32)), model.N_WEIGHTS)
        weights = [(v & 3) + ((v >> 2) & 3) + ((v >> 4) & 3) + ((v >> 6) & 3) - 6 for v in stream]
        self.assertEqual(model.weights_hash(model.pack(weights)).hex(),
                         "3547ea52b16744c825d96c7997d355baa19240f24649ea1ccdfb75fd7e281af9")
        proto = [bytes(v & 7 for v in pow.chacha8(blake3(b"neb-syn2-proto" + bytes([1, c])), 784)) for c in range(2)]

        def sample(i):
            noise = pow.chacha8(blake3(b"neb-syn2-sample" + bytes([1]) + chain.le32(i)), 784)
            return bytes(min(7, max(0, proto[i % 2][k] + (noise[k] & 3) - 1)) for k in range(784)), i % 2

        for j, (digest, ticket, indices) in enumerate(rows):
            key = blake3(b"neb-test-share2" + bytes([1]) + chain.le32(0) + chain.le32(j))
            self.assertEqual(pow.sample_indices(key, [2048])[0], indices)
            got = pow.gradient_digest(weights, [sample(i) for i in indices])
            self.assertEqual(got.hex(), digest)
            self.assertEqual(blake3(got + key).hex(), ticket)

    def test_difficulty_vectors_of_the_chain(self):
        # node/vectors/neb_asert_s0.txt of the NEB repository, runs neb7 and neb5: parent height, parent time, bits
        net = chain.Network("x", bytes(32), 0, 2, genesis_time=1800000000, genesis_bits=0xBB800000, pow_limit_bits=0xC2800000)
        for height, time, bits in ((0, 1800000000, 0xBB800000), (1, 1800000030, 0xBAF74C80), (4, 1800000765, 0xBBEAC780),
                                   (6, 1800001071, 0xBC918600), (13, 1800002376, 0xBDCA4000), (14, 1800002421, 0xBDC6C580),
                                   (1, 1799000000, 0x00800000)):
            self.assertEqual(pow.next_bits(net, height, time), bits)

    def test_late_blocks(self):
        net = chain.MAINNET
        self.assertEqual(pow.late_shift(net, 50000, 1899, [1000, 900]), 0)
        self.assertEqual(pow.late_shift(net, 50000, 1900, [1000, 900]), 1)
        self.assertEqual(pow.late_shift(net, 50000, 2020, [1000]), 2)
        self.assertEqual(pow.late_shift(net, 50000, 99999, [1000]), 5)
        self.assertEqual(pow.late_shift(net, 41939, 99999, [1000]), 0)

    def test_the_headers_before_the_block(self):
        m = fixture()
        p = m.proof
        for ancestors in (p.ancestors[:10], p.ancestors[1:] + p.ancestors[:1],
                          p.ancestors[:5] + (p.ancestors[5][:79] + bytes([p.ancestors[5][79] ^ 1]),) + p.ancestors[6:]):
            bad = Models(m.network, m.weights, chain.Proof(p.header, p.coinbase, p.branch, p.tx_count, p.shares_root, ancestors))
            self.assertRaises(ProofError, bad.verify_work, None)
        self.assertEqual(Models.from_json(m.to_json()), m)

    @unittest.skipUnless(os.environ.get("NEB_DATASETS"), "set NEB_DATASETS to the dataset file of the main network")
    def test_proof_of_work_of_a_mainnet_block(self):
        m = fixture()
        datasets = Datasets.load(os.environ["NEB_DATASETS"], m.network)
        work = m.verify_work(datasets)
        self.assertEqual(work.bits, 0xBA80DEAF)
        self.assertEqual(work.attempts, 139787525327333)
        p = m.proof
        other = chain.Proof(p.header[:76] + bytes([p.header[76] ^ 1]) + p.header[77:], p.coinbase, p.branch, p.tx_count,
                            p.shares_root, p.ancestors)
        self.assertRaises(ProofError, Models(m.network, m.weights, other).verify_work, datasets)
        self.assertRaises(ProofError, m.verify_work, datasets, 0)  # a clock before the block: dated in the future


_MAIN_C = r"""
#include <stdio.h>
#include "neb_model.h"
int main(void)
{
    char line[1024];
    uint8_t x[784];
    int32_t out[2];
    int i, label;
    while (fgets(line, sizeof line, stdin)) {
        for (i = 0; i < 784; i++)
            x[i] = (uint8_t)(line[i] - '0');
        label = neb_forward(x, out);
        printf("%ld %ld %d\n", (long)out[0], (long)out[1], label);
    }
    return 0;
}
"""


@unittest.skipUnless(shutil.which("cc") or shutil.which("gcc"), "no C compiler")
class CHeader(unittest.TestCase):
    def test_the_c_forward_pass_gives_the_python_outputs(self):
        m = fixture()
        rnd = random.Random(7)
        with open(os.path.join(HERE, "kep1_vectors.json"), encoding="ascii") as fh:
            inputs = [[int(c) for c in v["input"]] for v in json.load(fh)]
        inputs += [[0] * 784, [7] * 784] + [[rnd.randrange(8) for _ in range(784)] for _ in range(20)]
        cc = shutil.which("cc") or shutil.which("gcc")
        for slot in (0, 1):
            with tempfile.TemporaryDirectory() as d:
                with open(os.path.join(d, "neb_model.h"), "w", encoding="ascii") as fh:
                    fh.write(c_header(m, slot))
                with open(os.path.join(d, "main.c"), "w", encoding="ascii") as fh:
                    fh.write(_MAIN_C)
                exe = os.path.join(d, "main.exe")
                subprocess.run([cc, "-std=c99", "-O2", "-Wall", "-Wextra", "-pedantic", "-Werror", "-o", exe,
                                os.path.join(d, "main.c")], check=True)
                lines = "".join("".join(map(str, x)) + "\n" for x in inputs) + "8" + "0" * 783 + "\n"
                got = subprocess.run([exe], input=lines, capture_output=True, text=True, check=True).stdout.split("\n")
            w = model.unpack(m.weights[slot])
            for x, line in zip(inputs, got):
                z0, z1 = model.forward(w, x)
                self.assertEqual(line, "%d %d %d" % (z0, z1, int(z1 > z0)))
            self.assertTrue(got[len(inputs)].endswith(" -1"))  # a value above 7 is refused


if __name__ == "__main__":
    unittest.main()
