"""Reads the models from NEB nodes over JSON-RPC and waits for the block that commits to them."""
import json
import time
import urllib.request

from . import __version__
from .chain import MAINNET, Header, Network, Proof, ProofError, parse_block
from .verify import ANCESTORS, Models


class RpcError(RuntimeError):
    pass


def rpc(url: str, method: str, params=(), timeout: float = 30.0):
    body = json.dumps({"jsonrpc": "1.0", "id": 1, "method": method, "params": list(params)}).encode()
    req = urllib.request.Request(url, body, {"content-type": "application/json", "user-agent": "neb-sdk/" + __version__})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        answer = json.loads(r.read())
    if answer.get("error"):
        raise RpcError("%s: %s" % (method, answer["error"]))
    return answer["result"]


class Client:
    """`nodes` are the JSON-RPC addresses of one or more nodes. Every node must give the same block ids.

    The nodes tell which chain has the most work, so name nodes run by different people. `Models.verify_work`
    recomputes the proof of work of the block that carries the commitment.
    """

    def __init__(self, nodes, network: Network = MAINNET):
        self.nodes = [nodes] if isinstance(nodes, str) else list(nodes)
        if not self.nodes:
            raise ValueError("name at least one node")
        self.network = network

    def _all(self, method, params=()):
        answers = [rpc(n, method, params) for n in self.nodes]
        if any(a != answers[0] for a in answers):
            raise ProofError("the nodes disagree on %s" % method)
        return answers[0]

    def on_chain(self, block_id: bytes, height: int) -> bool:
        """True when every node has this block at this height of its best chain."""
        try:
            return self._all("getblockhash", [height]) == block_id.hex()
        except RpcError:
            return False

    def tip_models(self):
        """The weights of every slot in the state of the tip, as the first node gives them. Nothing is proved yet."""
        node = self.nodes[0]
        for _ in range(5):
            info = rpc(node, "getinfo")
            if bytes.fromhex(info["chainid"]) != self.network.genesis_id:
                raise ProofError("the node is on another network")
            got = [rpc(node, "getmodel", [slot]) for slot in range(self.network.slots)]
            if all(m["blockhash"] == info["bestblockhash"] for m in got):
                return info["blocks"], bytes.fromhex(info["bestblockhash"]), tuple(bytes.fromhex(m["weights"]) for m in got)
        raise RpcError("the tip moved during every read")

    def fetch(self, confirmations: int = 1, timeout: float = 900.0, poll: float = 5.0) -> Models:
        """Reads the models of the tip, then waits for the next block, whose coinbase commits to them.

        Blocks come every 60 s on average, so this takes about a minute, more with `confirmations` above 1: the
        number of blocks that every node must have above the models' block.
        """
        if confirmations < 1:
            raise ValueError("the commitment is in the next block: confirmations is at least 1")
        height, tip, weights = self.tip_models()
        deadline = time.monotonic() + timeout
        while min(rpc(n, "getblockcount") for n in self.nodes) < height + confirmations:
            if time.monotonic() > deadline:
                raise TimeoutError("no block came above height %d" % height)
            time.sleep(poll)
        child_id = self._all("getblockhash", [height + 1])
        block = parse_block(bytes.fromhex(rpc(self.nodes[0], "getblock", [child_id])))
        if block.header.id.hex() != child_id:
            raise ProofError("the node gave another block")
        if block.header.parent != tip:
            raise ProofError("the chain moved to another branch: fetch again")
        ancestors, parent = [], block.header.parent
        for _ in range(ANCESTORS):
            raw = bytes.fromhex(rpc(self.nodes[0], "getblock", [parent.hex()]))[:80]
            ancestors.append(raw)
            parent = Header(raw).parent
        models = Models(self.network, weights, Proof.from_block(block, ancestors))
        if models.verify().height != height + 1:
            raise ProofError("the coinbase names another height")
        return models
