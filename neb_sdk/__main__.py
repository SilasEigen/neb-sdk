"""Command line: python -m neb_sdk fetch | verify | predict | header."""
import argparse
import json
import sys

from .client import Client
from .export import c_header
from .pow import Datasets
from .verify import Models, predict


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="neb_sdk", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch", help="read the models of the tip and wait for the block that commits to them")
    f.add_argument("--node", action="append", required=True, help="JSON-RPC address of a node; repeat for more nodes")
    f.add_argument("--confirmations", type=int, default=1)
    f.add_argument("--out", required=True, help="file to write the models and their proof to")
    v = sub.add_parser("verify", help="check a file written by fetch")
    v.add_argument("file")
    v.add_argument("--node", action="append", default=[], help="also ask these nodes whether the block is on their chain")
    v.add_argument("--dataset", help="the dataset file of the network: also recompute the proof of work of the block")
    q = sub.add_parser("predict", help="run a model on 784 input values and print the receipt")
    q.add_argument("file")
    q.add_argument("--slot", type=int, required=True)
    q.add_argument("--input", required=True, help="a JSON file: a list of 784 integers in 0..7")
    h = sub.add_parser("header", help="write a C header with the weights of one model and its forward pass")
    h.add_argument("file")
    h.add_argument("--slot", type=int, required=True)
    h.add_argument("--out", required=True, help="the .h file to write")
    a = p.parse_args(argv)

    if a.cmd == "fetch":
        models = Client(a.node).fetch(a.confirmations)
        with open(a.out, "w", encoding="ascii") as fh:
            fh.write(models.to_json())
        c = models.verify()
        print("models of block %d (%s), committed in block %s" % (c.height - 1, c.model_block_id.hex(), c.block_id.hex()))
        return 0
    with open(a.file, encoding="ascii") as fh:
        models = Models.from_json(fh.read())
    if a.cmd == "verify":
        c = models.verify()
        print("models of block %d (%s), committed in block %s" % (c.height - 1, c.model_block_id.hex(), c.block_id.hex()))
        if a.dataset:
            w = models.verify_work(Datasets.load(a.dataset, models.network))
            print("proof of work valid at bits %08x: about %d attempts" % (w.bits, w.attempts))
        if a.node:
            ok = Client(a.node, models.network).on_chain(c.block_id, c.height)
            print("on the chain of the nodes" if ok else "NOT on the chain of the nodes")
            return 0 if ok else 1
        return 0
    if a.cmd == "header":
        with open(a.out, "w", encoding="ascii", newline="\n") as fh:
            fh.write(c_header(models, a.slot))
        print("model of slot %d at block %d written to %s" % (a.slot, models.verify().height - 1, a.out))
        return 0
    with open(a.input, encoding="ascii") as fh:
        x = json.load(fh)
    json.dump(predict(models, a.slot, x), sys.stdout, indent=1)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
