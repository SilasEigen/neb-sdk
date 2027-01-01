"""Models with the proof that a block commits to them, and receipts for their answers."""
import json
import time
from dataclasses import dataclass

from .blake3 import blake3
from .chain import MAINNET, Commitment, Header, Network, Proof, ProofError, read_commitment
from .model import forward, state_hash, unpack, weights_hash
from .pow import Datasets, bits_to_target, combined_ticket, late_shift, next_bits

ANCESTORS = 11  # the block times that the time rule and the late rule read

NETWORKS = {MAINNET.name: MAINNET}


@dataclass(frozen=True)
class Models:
    """The packed weights of every slot in the state of one block, and the proof from the next block."""
    network: Network
    weights: tuple  # packed weights, one entry per slot
    proof: Proof

    def verify(self) -> Commitment:
        """Checks the weights against the proof. Raises ProofError when they do not match.

        The result names the block that carries the commitment. Nothing here tells whether that block belongs to the
        chain with the most work: ask nodes you trust (`Client.on_chain`), or compare with an explorer.
        """
        if len(self.weights) != self.network.slots:
            raise ProofError("the network has %d models" % self.network.slots)
        commitment = read_commitment(self.proof, self.network)
        if state_hash(self.weights) != commitment.state_hash:
            raise ProofError("the block does not commit to these weights")
        return commitment

    def verify_work(self, datasets: Datasets, now: float = None) -> "Work":
        """Recomputes the proof of work of the block that carries the commitment. Raises ProofError when it fails.

        The ticket of that block is computed on these weights and on the dataset file, and compared with the target
        that the difficulty rule gives for the block's height and the time of its parent. A forged set of weights
        then costs the work of a block at that difficulty. The check covers one block: it does not compare this
        block's chain with another one.
        """
        commitment = self.verify()
        header = Header(self.proof.header)
        ancestors = [Header(a) for a in self.proof.ancestors]
        if len(ancestors) != ANCESTORS:
            raise ProofError("the work check needs the headers of the %d blocks before" % ANCESTORS)
        child = header
        for a in ancestors:
            if a.id != child.parent:
                raise ProofError("the headers before the block do not chain")
            child = a
        times = sorted(a.time for a in ancestors)
        if header.time <= times[ANCESTORS // 2]:
            raise ProofError("the block is dated before the median of the blocks before it")
        if header.time > (time.time() if now is None else now) + 120:
            raise ProofError("the block is dated in the future")
        if header.bits != next_bits(self.network, commitment.height - 1, ancestors[0].time):
            raise ProofError("the difficulty of the block does not follow the rule")
        shift = late_shift(self.network, commitment.height, header.time, times)
        target = min(bits_to_target(header.bits) << shift, (1 << 256) - 1)
        ticket = combined_ticket([unpack(w) for w in self.weights], datasets, header.id)
        if ticket > target:
            raise ProofError("the block has no valid proof of work on these weights")
        return Work(commitment, header.bits, target, (1 << 256) // (target + 1))

    def to_json(self) -> str:
        return json.dumps({"network": self.network.name, "weights": [w.hex() for w in self.weights],
                           "proof": self.proof.to_json()}, indent=1)

    @classmethod
    def from_json(cls, text: str) -> "Models":
        d = json.loads(text)
        if d["network"] not in NETWORKS:
            raise ProofError("unknown network")
        return cls(NETWORKS[d["network"]], tuple(bytes.fromhex(w) for w in d["weights"]), Proof.from_json(d["proof"]))


@dataclass(frozen=True)
class Work:
    commitment: Commitment
    bits: int  # the compact target in the header
    target: int  # the target the ticket was compared with
    attempts: int  # the expected number of attempts a block at this target costs


def input_hash(x) -> bytes:
    return blake3(bytes(x))


def predict(models: Models, slot: int, x) -> dict:
    """Runs the model of a slot on 784 input values and returns a receipt.

    Anyone who holds the same `Models` and the same input recomputes the receipt bit for bit with `check_receipt`.
    """
    commitment = models.verify()
    z0, z1 = forward(unpack(models.weights[slot]), x)
    return {
        "network": models.network.name,
        "height": commitment.height - 1,
        "block": commitment.model_block_id.hex(),
        "committed_in": commitment.block_id.hex(),
        "state_hash": commitment.state_hash.hex(),
        "slot": slot,
        "weights_hash": weights_hash(models.weights[slot]).hex(),
        "input_hash": input_hash(x).hex(),
        "outputs": [z0, z1],
        "label": int(z1 > z0),
    }


def check_receipt(receipt: dict, models: Models, x) -> None:
    """Raises ProofError unless the receipt is what `predict` gives for these models and this input."""
    if predict(models, int(receipt["slot"]), x) != receipt:
        raise ProofError("the receipt does not match these models and this input")
