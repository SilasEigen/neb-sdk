"""BLAKE3 with a 32-byte output, in plain Python, written from the public specification.

The models and the proofs of this package are a few kilobytes, so speed does not matter here. The tests check
this code against the published test values of BLAKE3.
"""
import struct

_M = 0xFFFFFFFF
_IV = (0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19)
_PERM = (2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8)
_CHUNK_START, _CHUNK_END, _PARENT, _ROOT = 1, 2, 4, 8


def _g(v, a, b, c, d, mx, my):
    v[a] = (v[a] + v[b] + mx) & _M
    x = v[d] ^ v[a]
    v[d] = ((x >> 16) | (x << 16)) & _M
    v[c] = (v[c] + v[d]) & _M
    x = v[b] ^ v[c]
    v[b] = ((x >> 12) | (x << 20)) & _M
    v[a] = (v[a] + v[b] + my) & _M
    x = v[d] ^ v[a]
    v[d] = ((x >> 8) | (x << 24)) & _M
    v[c] = (v[c] + v[d]) & _M
    x = v[b] ^ v[c]
    v[b] = ((x >> 7) | (x << 25)) & _M


def _compress(cv, m, counter, block_len, flags):
    v = list(cv) + list(_IV[:4]) + [counter & _M, counter >> 32, block_len, flags]
    m = list(m)
    for r in range(7):
        _g(v, 0, 4, 8, 12, m[0], m[1])
        _g(v, 1, 5, 9, 13, m[2], m[3])
        _g(v, 2, 6, 10, 14, m[4], m[5])
        _g(v, 3, 7, 11, 15, m[6], m[7])
        _g(v, 0, 5, 10, 15, m[8], m[9])
        _g(v, 1, 6, 11, 12, m[10], m[11])
        _g(v, 2, 7, 8, 13, m[12], m[13])
        _g(v, 3, 4, 9, 14, m[14], m[15])
        if r < 6:
            m = [m[i] for i in _PERM]
    return [v[i] ^ v[i + 8] for i in range(8)]


def _words(block):
    return struct.unpack("<16I", block.ljust(64, b"\0"))


def _chunk_cv(chunk, counter, root):
    cv = _IV
    n = max(1, (len(chunk) + 63) // 64)
    for b in range(n):
        block = chunk[b * 64:(b + 1) * 64]
        flags = _CHUNK_START if b == 0 else 0
        if b == n - 1:
            flags |= _CHUNK_END | (_ROOT if root else 0)
        cv = _compress(cv, _words(block), counter, len(block), flags)
    return cv


def _tree_cv(data, first, n_chunks, root):
    if n_chunks == 1:
        return _chunk_cv(data[first * 1024:(first + 1) * 1024], first, root)
    left = 1 << ((n_chunks - 1).bit_length() - 1)
    lcv = _tree_cv(data, first, left, False)
    rcv = _tree_cv(data, first + left, n_chunks - left, False)
    return _compress(_IV, lcv + rcv, 0, 64, _PARENT | (_ROOT if root else 0))


def blake3(data: bytes) -> bytes:
    data = bytes(data)
    n_chunks = max(1, (len(data) + 1023) // 1024)
    return struct.pack("<8I", *_tree_cv(data, 0, n_chunks, True))
