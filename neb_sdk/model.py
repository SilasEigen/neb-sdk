"""The KEP1 network of the NEB chain: weights, hashes and the integer forward pass.

spec/nebhash-v2.md section 3.1 and 4.1 of the NEB repository. Every operation is on integers, so the same input and
the same weights give the same output on every machine.
"""
from .blake3 import blake3

N_INPUTS = 784  # a global view of 583 values and a local view of 201, each in 0..7
N_GLOBAL, N_LOCAL = 583, 201
N_WEIGHTS = 26000
PACKED_SIZE = N_WEIGHTS // 2

# conv1d, kernel 5, padding 2, max pool 4: (inputs, filters, length, input offset, source layer, shift)
_CONV = ((1, 8, 583, 0, None, 2), (8, 16, 145, 0, 0, 4), (1, 8, 201, 583, None, 3), (8, 16, 50, 0, 2, 4))
# linear: (inputs, outputs, source layers, shift)
_LINEAR = ((768, 32, (1, 3), 5), (32, 2, (4,), 4))


def unpack(packed: bytes) -> list:
    """Two signed 4-bit weights per byte, the low nibble first (spec/shares.md section 3.4)."""
    if len(packed) != PACKED_SIZE:
        raise ValueError("a KEP1 model has %d bytes of packed weights" % PACKED_SIZE)
    w = []
    for b in packed:
        lo, hi = b & 15, b >> 4
        w.append(lo - 16 if lo > 7 else lo)
        w.append(hi - 16 if hi > 7 else hi)
    return w


def pack(weights) -> bytes:
    if len(weights) % 2 or any(not -8 <= v <= 7 for v in weights):
        raise ValueError("weights are in -8..7 and come in pairs")
    return bytes((weights[i] & 15) | ((weights[i + 1] & 15) << 4) for i in range(0, len(weights), 2))


def weights_hash(packed: bytes) -> bytes:
    return blake3(b"neb-model-weights" + packed)


def state_hash(packed_models) -> bytes:
    """The hash of a state: one model per slot, in slot order (spec/shares.md section 11.2)."""
    hashes = [weights_hash(p) for p in packed_models]
    return hashes[0] if len(hashes) == 1 else blake3(b"neb-models" + b"".join(hashes))


def _act(z: int, shift: int) -> int:
    return min(7, max(-8, (z + (1 << (shift - 1))) >> shift))


def forward(weights, x) -> tuple:
    """The two sums of the output layer, before their shift: (class 0, class 1)."""
    if len(weights) != N_WEIGHTS:
        raise ValueError("a KEP1 model has %d weights" % N_WEIGHTS)
    if len(x) != N_INPUTS or any(not 0 <= v <= 7 for v in x):
        raise ValueError("an input has %d values in 0..7" % N_INPUTS)
    x = list(x)
    outs, at = [], 0
    for cin, cout, n, off, src, shift in _CONV:
        a = [x[off:off + n]] if src is None else outs[src]
        padded = [[0, 0] + row + [0, 0] for row in a]
        layer = []
        for o in range(cout):
            z = [0] * n
            for c in range(cin):
                row = padded[c]
                for k in range(5):
                    wk = weights[at + (o * cin + c) * 5 + k]
                    if wk:
                        for i in range(n):
                            z[i] += wk * row[i + k]
            act = [_act(v, shift) for v in z]
            layer.append([max(act[i:i + 4]) for i in range(0, n // 4 * 4, 4)])
        outs.append(layer)
        at += cout * cin * 5
    z = []
    for cin, cout, src, shift in _LINEAR:
        a = [v for j in src for row in (outs[j] if isinstance(outs[j][0], list) else [outs[j]]) for v in row]
        z = [sum(weights[at + o * cin + i] * a[i] for i in range(cin)) for o in range(cout)]
        outs.append([_act(v, shift) for v in z])
        at += cout * cin
    return z[0], z[1]
