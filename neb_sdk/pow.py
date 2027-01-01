"""The proof of work of a NEB block, recomputed from the models, the dataset file and the header.

A block B with parent P is valid when combined_ticket(M(P), BLAKE3(header of B)) <= target, and the coinbase of B
names the hash of M(P). So the weights that a proof carries are the ones the ticket of its block is computed on:
the check needs the dataset file of the network and no replay of the chain.

spec/combined-ticket.md sections 3 and 4, spec/nebhash-v2.md section 4, spec/shares.md sections 3.2 and 5.3,
spec/node.md sections 4.1, 6.1 and 6.2 of the NEB repository.
"""
import hashlib

from .blake3 import blake3
from .chain import ProofError
from .model import N_INPUTS, N_WEIGHTS

M32 = 0xFFFFFFFF
SAMPLES = 16  # samples of one attempt, per slot
CLIP = 256
RECORD = N_INPUTS + 1


def chacha8(key: bytes, n: int) -> bytes:
    """The first n bytes of the ChaCha8 keystream of a 32-byte key, 64-bit block counter, zero IV."""
    kw = [int.from_bytes(key[i:i + 4], "little") for i in range(0, 32, 4)]
    out = bytearray()
    counter = 0
    while len(out) < n:
        s = [0x61707865, 0x3320646E, 0x79622D32, 0x6B206574] + kw + [counter & M32, counter >> 32, 0, 0]
        x = list(s)
        for _ in range(4):
            for a, b, c, d in ((0, 4, 8, 12), (1, 5, 9, 13), (2, 6, 10, 14), (3, 7, 11, 15),
                               (0, 5, 10, 15), (1, 6, 11, 12), (2, 7, 8, 13), (3, 4, 9, 14)):
                x[a] = (x[a] + x[b]) & M32
                v = x[d] ^ x[a]
                x[d] = ((v << 16) | (v >> 16)) & M32
                x[c] = (x[c] + x[d]) & M32
                v = x[b] ^ x[c]
                x[b] = ((v << 12) | (v >> 20)) & M32
                x[a] = (x[a] + x[b]) & M32
                v = x[d] ^ x[a]
                x[d] = ((v << 8) | (v >> 24)) & M32
                x[c] = (x[c] + x[d]) & M32
                v = x[b] ^ x[c]
                x[b] = ((v << 7) | (v >> 25)) & M32
        for i in range(16):
            out += ((x[i] + s[i]) & M32).to_bytes(4, "little")
        counter += 1
    return bytes(out[:n])


class Datasets:
    """The dataset file of a network: one KEP1 dataset per slot (spec/shares.md section 11.6)."""

    def __init__(self, data: bytes, slots: int):
        if data[:4] != b"NMDS" or int.from_bytes(data[4:8], "little") != slots:
            raise ValueError("not a dataset file of %d datasets" % slots)
        self.data, self.sets, at = data, [], 8
        for _ in range(slots):
            if data[at:at + 8] != b"NMD2" + (1).to_bytes(4, "little"):
                raise ValueError("a slot does not hold a KEP1 dataset")
            n = int.from_bytes(data[at + 8:at + 12], "little")
            self.sets.append((at + 12, n))
            at += 12 + n * RECORD
        if at != len(data) or any(n < 1 for _, n in self.sets):
            raise ValueError("the dataset file has the wrong size")

    @classmethod
    def load(cls, path: str, network) -> "Datasets":
        with open(path, "rb") as fh:
            data = fh.read()
        if hashlib.sha256(data).digest() != network.dataset_sha256:
            raise ValueError("this is not the dataset file of %s" % network.name)
        return cls(data, network.slots)

    def count(self, slot: int) -> int:
        return self.sets[slot][1]

    def sample(self, slot: int, i: int):
        """(784 input values, label)"""
        at = self.sets[slot][0] + i * RECORD
        return self.data[at:at + N_INPUTS], self.data[at + N_INPUTS]


def _rshift(x: int, n: int) -> int:
    return (x + (1 << (n - 1))) >> n


def _clip(v: int) -> int:
    return -8 if v < -8 else 7 if v > 7 else v


# conv1d, kernel 5, padding 2, max pool 4: (inputs, filters, length, source layer, shift, shift of the error passed back)
_CONV = ((1, 8, 583, None, 2, 0), (8, 16, 145, 0, 4, 5), (1, 8, 201, None, 3, 0), (8, 16, 50, 2, 4, 4))
_AT = (0, 40, 680, 720, 1360, 25936)  # where the weights of each layer start


def _conv(weights, rows, layer):
    cin, cout, n, _, shift, _ = _CONV[layer]
    at = _AT[layer]
    padded = [[0, 0] + list(r) + [0, 0] for r in rows]
    ys, outs, args = [], [], []
    for o in range(cout):
        z = [0] * n
        for c in range(cin):
            row = padded[c]
            for k in range(5):
                wk = weights[at + (o * cin + c) * 5 + k]
                if wk:
                    for i in range(n):
                        z[i] += wk * row[i + k]
        y = [_rshift(v, shift) for v in z]
        out, arg = [], []
        for i in range(0, n // 4 * 4, 4):
            w = [_clip(v) for v in y[i:i + 4]]
            m = max(w)
            out.append(m)
            arg.append(i + w.index(m))  # the first position that holds the largest value
        ys.append(y)
        outs.append(out)
        args.append(arg)
    return padded, ys, outs, args


def _conv_back(weights, grad, layer, err, padded, ys, args):
    """Adds the weight gradient of a convolution; returns the error on the outputs of the layer before it."""
    cin, cout, n, src, _, sb = _CONV[layer]
    at = _AT[layer]
    mp = [[0] * (n + 4) for _ in range(cin)] if src is not None else None
    for o in range(cout):
        y, arg = ys[o], args[o]
        for j, e in enumerate(err[o]):
            p = arg[j]
            if e == 0 or not -8 <= y[p] <= 7:
                continue
            for c in range(cin):
                base = at + (o * cin + c) * 5
                row = padded[c]
                for k in range(5):
                    grad[base + k] += e * row[p + k]
                if mp is not None:
                    back = mp[c]
                    for k in range(5):
                        back[p + k] += weights[base + k] * e
    if mp is None:
        return None
    return [[_clip(_rshift(v, sb)) for v in back[2:2 + n]] for back in mp]


def gradient_digest(weights, samples) -> bytes:
    """The digest of the clipped gradient of an attempt: 16 (inputs, label) samples on one KEP1 model."""
    if len(weights) != N_WEIGHTS:
        raise ValueError("a KEP1 model has %d weights" % N_WEIGHTS)
    grad = [0] * N_WEIGHTS
    w5, w6 = _AT[4], _AT[5]
    for x, label in samples:
        p1, y1, o1, a1 = _conv(weights, [x[:583]], 0)
        p2, y2, o2, a2 = _conv(weights, o1, 1)
        p3, y3, o3, a3 = _conv(weights, [x[583:]], 2)
        p4, y4, o4, a4 = _conv(weights, o3, 3)
        flat = [v for row in o2 for v in row] + [v for row in o4 for v in row]
        y5 = [_rshift(sum(weights[w5 + h * 768 + i] * flat[i] for i in range(768)), 5) for h in range(32)]
        act5 = [_clip(v) for v in y5]
        out = [_clip(_rshift(sum(weights[w6 + o * 32 + h] * act5[h] for h in range(32)), 4)) for o in range(2)]
        # the output layer keeps its error where it saturates
        e6 = [_clip(out[o] - (7 if o == label else -8)) for o in range(2)]
        for o in range(2):
            if e6[o]:
                for h in range(32):
                    grad[w6 + o * 32 + h] += e6[o] * act5[h]
        d5 = [_clip(_rshift(sum(weights[w6 + o * 32 + h] * e6[o] for o in range(2)), 3)) if -8 <= y5[h] <= 7 else 0
              for h in range(32)]
        m = [0] * 768
        for h in range(32):
            d = d5[h]
            if d:
                base = w5 + h * 768
                for i in range(768):
                    grad[base + i] += d * flat[i]
                    m[i] += weights[base + i] * d
        e = [_clip(_rshift(v, 5)) for v in m]
        e2 = [e[c * 36:(c + 1) * 36] for c in range(16)]
        e4 = [e[576 + c * 12:576 + (c + 1) * 12] for c in range(16)]
        _conv_back(weights, grad, 0, _conv_back(weights, grad, 1, e2, p2, y2, a2), p1, y1, a1)
        _conv_back(weights, grad, 2, _conv_back(weights, grad, 3, e4, p4, y4, a4), p3, y3, a3)
    lanes = [0] * 8
    for layer in range(6):
        start, end = _AT[layer], _AT[layer + 1] if layer < 5 else N_WEIGHTS
        for f in range(end - start):
            g = grad[start + f]
            g = -CLIP if g < -CLIP else CLIP if g > CLIP else g
            lanes[f & 7] = (lanes[f & 7] + ((g & M32) ^ ((f + 7919 * (layer + 1)) & M32))) & M32
    return b"".join(v.to_bytes(4, "little") for v in lanes)


def sample_indices(key: bytes, counts) -> list:
    """The 16 samples of each slot for the key of an attempt."""
    u = chacha8(key, 64 * len(counts))
    return [[(int.from_bytes(u[64 * s + 4 * j:64 * s + 4 * j + 4], "little") * n) >> 32 for j in range(SAMPLES)]
            for s, n in enumerate(counts)]


def combined_ticket(models, datasets: Datasets, key: bytes) -> int:
    """The ticket of an attempt on one unpacked model per slot, as the integer that is compared with a target."""
    indices = sample_indices(key, [datasets.count(s) for s in range(len(models))])
    digests = [gradient_digest(w, [datasets.sample(s, i) for i in indices[s]]) for s, w in enumerate(models)]
    return int.from_bytes(blake3(b"".join(digests) + key), "little")


def bits_to_target(bits: int) -> int:
    shift, mantissa = bits >> 24, bits & 0xFFFFFF
    if shift > 232 or mantissa < 0x800000:
        raise ProofError("the compact target is not in its normal form")
    return mantissa << shift


def target_to_bits(target: int) -> int:
    shift = target.bit_length() - 24
    return (shift << 24) | (target >> shift)


def next_bits(network, parent_height: int, parent_time: int) -> int:
    """The bits of the block above a parent: ASERT anchored at the genesis block, 60 s spacing, 600 s half-life."""
    limit = bits_to_target(network.pow_limit_bits)
    drift = (parent_time - network.genesis_time) - 60 * parent_height
    scaled = drift * 65536
    exponent = abs(scaled) // 600 * (1 if scaled >= 0 else -1)  # the division truncates toward zero
    shifts, frac = exponent >> 16, exponent & 0xFFFF
    factor = 65536 + ((195766423245049 * frac + 971821376 * frac * frac + 5127 * frac * frac * frac + (1 << 47)) >> 48)
    target = bits_to_target(network.genesis_bits) * factor
    shifts -= 16
    target = target >> -shifts if shifts <= 0 else target << shifts
    return target_to_bits(min(max(target, 0x800000), limit))


def late_shift(network, height: int, time: int, last_times) -> int:
    """How many times the target of a block doubles because it is dated long after the last 11 blocks."""
    late = time - max(last_times)
    if height < network.late_from or late < 900:
        return 0
    return min(5, 1 + (late - 900) // 120)
