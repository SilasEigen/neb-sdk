"""Blocks of the NEB chain and the proof that a block commits to a set of model weights.

Formats: spec/node.md sections 4 and 5 of the NEB repository. Commitment: spec/combined-ticket.md section 11.
From the commitment height on, the coinbase witness of a block of height h starts with LE32(h) || state_hash(M(P)),
where M(P) is the state of the parent: the models the block was mined on. The header commits to the coinbase through
body_root, so the proof of work of the block covers the hash of those models.
"""
from dataclasses import dataclass

from .blake3 import blake3

HEADER_SIZE = 80
MAX_BLOCK_SIZE = 1_000_000
MAX_SHARES = 256


class ProofError(ValueError):
    """The data does not prove what it claims."""


@dataclass(frozen=True)
class Network:
    name: str
    genesis_id: bytes
    commit_height: int  # the first height whose coinbase names the models
    slots: int
    genesis_time: int = 0
    genesis_bits: int = 0
    pow_limit_bits: int = 0
    late_from: int = 0  # the height from which a late block meets an easier target
    dataset_sha256: bytes = b""


MAINNET = Network(
    "mainnet",
    bytes.fromhex("da2f5af7bb4c5e2bcc8d558b2f4f01d4c88557a943e6cff9cd035638fe9439ae"),
    30420,
    2,
    genesis_time=1795010400,
    genesis_bits=0xC7B38C00,
    pow_limit_bits=0xD5800000,
    late_from=41940,
    dataset_sha256=bytes.fromhex("57e22a4b8aacecb2ebae62f76307ddccb04198ed5c4ba15c1dee90ca7a7c2174"),
)


def le32(v: int) -> bytes:
    return (v & 0xFFFFFFFF).to_bytes(4, "little")


def tagged(tag: str, *parts: bytes) -> bytes:
    return blake3(tag.encode("ascii") + b"".join(parts))


class _Reader:
    def __init__(self, data: bytes):
        self.data, self.at = data, 0

    def take(self, n: int) -> bytes:
        if n < 0 or self.at + n > len(self.data):
            raise ProofError("truncated data")
        out = self.data[self.at:self.at + n]
        self.at += n
        return out

    def varint(self) -> int:
        first = self.take(1)[0]
        if first < 0xFD:
            return first
        size, low = {0xFD: (2, 0xFD), 0xFE: (4, 0x10000), 0xFF: (8, 0x100000000)}[first]
        value = int.from_bytes(self.take(size), "little")
        if value < low:
            raise ProofError("varint not in its shortest form")
        return value


def encode_varint(v: int) -> bytes:
    if v < 0xFD:
        return bytes([v])
    if v < 0x10000:
        return b"\xfd" + v.to_bytes(2, "little")
    if v < 0x100000000:
        return b"\xfe" + v.to_bytes(4, "little")
    return b"\xff" + v.to_bytes(8, "little")


@dataclass(frozen=True)
class Header:
    raw: bytes

    def __post_init__(self):
        if len(self.raw) != HEADER_SIZE:
            raise ProofError("a header has 80 bytes")
        if int.from_bytes(self.raw[0:4], "little") != 1:
            raise ProofError("header version is not 1")

    @property
    def id(self) -> bytes:
        return blake3(self.raw)

    @property
    def parent(self) -> bytes:
        return self.raw[4:36]

    @property
    def body_root(self) -> bytes:
        return self.raw[36:68]

    @property
    def time(self) -> int:
        return int.from_bytes(self.raw[68:72], "little")

    @property
    def bits(self) -> int:
        return int.from_bytes(self.raw[72:76], "little")


def _skip_tx(r: _Reader) -> bytes:
    """Reads one transaction and returns its bytes."""
    start = r.at
    r.take(1)  # version
    for _ in range(r.varint()):  # every read is bounded by the data, so the counts need no other limit here
        r.take(36)
        r.take(r.varint())
    r.take(41 * r.varint())
    return r.data[start:r.at]


def coinbase_witness(tx: bytes) -> bytes:
    """The witness of a coinbase: one input with a zero txid and the index 0xFFFFFFFF."""
    r = _Reader(tx)
    r.take(1)
    if r.varint() != 1:
        raise ProofError("a coinbase has one input")
    if r.take(36) != bytes(32) + b"\xff\xff\xff\xff":
        raise ProofError("not a coinbase")
    witness = r.take(r.varint())
    n_out = r.varint()
    r.take(41 * n_out)
    if r.at != len(tx):
        raise ProofError("bytes after the transaction")
    return witness


def leaf(tx: bytes) -> bytes:
    return tagged("leaf", blake3(tx))


def node(left: bytes, right: bytes) -> bytes:
    return tagged("node", left, right)


def merkle_root(leaves):
    """An odd node at a level is promoted unchanged, never duplicated."""
    level = list(leaves)
    if not level:
        raise ProofError("a block has at least one transaction")
    while len(level) > 1:
        nxt = [node(level[i], level[i + 1]) for i in range(0, len(level) - 1, 2)]
        if len(level) % 2:
            nxt.append(level[-1])
        level = nxt
    return level[0]


def first_branch(leaves):
    """The right-hand siblings of leaf 0 from the bottom up. Leaf 0 is a left node at every level."""
    level, branch = list(leaves), []
    while len(level) > 1:
        branch.append(level[1])
        nxt = [node(level[i], level[i + 1]) for i in range(0, len(level) - 1, 2)]
        if len(level) % 2:
            nxt.append(level[-1])
        level = nxt
    return branch


def branch_length(tx_count: int) -> int:
    n, depth = tx_count, 0
    while n > 1:
        n, depth = (n + 1) // 2, depth + 1
    return depth


def body_root(tx_count: int, root: bytes, shares_root: bytes) -> bytes:
    return tagged("body", le32(tx_count), root, shares_root)


@dataclass(frozen=True)
class Block:
    header: Header
    txs: tuple
    shares: bytes  # the share records, 40 bytes each

    @property
    def shares_root(self) -> bytes:
        return blake3(self.shares)


def parse_block(raw: bytes) -> Block:
    """Decodes a block and checks that its header commits to its body."""
    if len(raw) > MAX_BLOCK_SIZE:
        raise ProofError("block too large")
    r = _Reader(raw)
    header = Header(r.take(HEADER_SIZE))
    count = r.varint()
    if count < 1:
        raise ProofError("a block has at least one transaction")
    txs = tuple(_skip_tx(r) for _ in range(count))
    k = r.varint()
    if k > MAX_SHARES:
        raise ProofError("too many share records")
    shares = r.take(40 * k)
    if r.at != len(raw):
        raise ProofError("bytes after the block")
    block = Block(header, txs, shares)
    root = merkle_root([leaf(tx) for tx in txs])
    if body_root(count, root, block.shares_root) != header.body_root:
        raise ProofError("the header does not commit to this body")
    return block


@dataclass(frozen=True)
class Proof:
    """What a client that holds a block id needs to check the models of the parent of that block."""
    header: bytes  # the 80-byte header of the block
    coinbase: bytes  # its first transaction
    branch: tuple  # the Merkle branch of the coinbase
    tx_count: int
    shares_root: bytes
    ancestors: tuple = ()  # the headers of the 11 blocks before it, the parent in front: for the work check

    @classmethod
    def from_block(cls, block: Block, ancestors=()) -> "Proof":
        return cls(block.header.raw, block.txs[0], tuple(first_branch([leaf(tx) for tx in block.txs])),
                   len(block.txs), block.shares_root, tuple(ancestors))

    def to_json(self) -> dict:
        return {"header": self.header.hex(), "coinbase": self.coinbase.hex(), "branch": [b.hex() for b in self.branch],
                "tx_count": self.tx_count, "shares_root": self.shares_root.hex(),
                "ancestors": [a.hex() for a in self.ancestors]}

    @classmethod
    def from_json(cls, d: dict) -> "Proof":
        return cls(bytes.fromhex(d["header"]), bytes.fromhex(d["coinbase"]), tuple(bytes.fromhex(b) for b in d["branch"]),
                   int(d["tx_count"]), bytes.fromhex(d["shares_root"]),
                   tuple(bytes.fromhex(a) for a in d.get("ancestors", ())))


@dataclass(frozen=True)
class Commitment:
    block_id: bytes  # the block that carries the commitment
    height: int  # its height
    model_block_id: bytes  # its parent: the block whose state is committed
    state_hash: bytes


def read_commitment(proof: Proof, network: Network = MAINNET) -> Commitment:
    """Checks a proof against its own header and returns what the block commits to.

    The caller still has to know that `block_id` is a block of the chain with the most work: this function evaluates
    no proof of work.
    """
    header = Header(proof.header)
    if proof.tx_count < 1 or len(proof.branch) != branch_length(proof.tx_count):
        raise ProofError("the branch does not fit the transaction count")
    if len(proof.shares_root) != 32 or any(len(b) != 32 for b in proof.branch):
        raise ProofError("a hash has 32 bytes")
    acc = leaf(proof.coinbase)
    for sibling in proof.branch:
        acc = node(acc, sibling)
    if body_root(proof.tx_count, acc, proof.shares_root) != header.body_root:
        raise ProofError("the header does not commit to this coinbase")
    witness = coinbase_witness(proof.coinbase)
    if len(witness) < 36:
        raise ProofError("the coinbase names no models")
    height = int.from_bytes(witness[0:4], "little")
    if height < network.commit_height:
        raise ProofError("below height %d a coinbase does not commit to the models" % network.commit_height)
    return Commitment(header.id, height, header.parent, witness[4:36])
