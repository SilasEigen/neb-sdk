//! Private one-node chain for the tests of the JavaScript package. `paynet vectors` prints payments signed by
//! neb-wallet; `paynet node` serves JSON-RPC and reads commands on stdin: `mine N`, `reorg N`, `quit`.
use std::io::BufRead;

use neb_chain::state::{project_share, subsidy};
use neb_chain::tx::{LOCK_KEYED, LOCK_SINGLE, Transaction};
use neb_chain::{Lock, OutPoint, demo};
use neb_node::params::NetworkParams;
use neb_node::{Node, NodeConfig};
use neb_wallet::{OwnedUtxo, Wallet, encode_keyed_address, pay_with};
use neb_wallet::address::encode_address;
use neb_wallet::pq::{PqKeys, Signer};

const T0: u32 = 1_700_000_000;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn wallet(dir: &std::path::Path, secrets: &[[u8; 32]]) -> Wallet {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join("keys.txt");
    std::fs::write(&path, secrets.iter().map(|s| hex(s) + "\n").collect::<String>()).unwrap();
    Wallet::load(&path).unwrap()
}

/// xorshift64*: the cases are the same at every run.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn bytes(&mut self) -> [u8; 32] {
        let mut b = [0u8; 32];
        for c in b.chunks_mut(8) {
            c.copy_from_slice(&self.next().to_le_bytes());
        }
        b
    }
}

fn vectors(dir: &std::path::Path) {
    let mut r = Rng(0x9E37_79B9_7F4A_7C15);
    let mut cases = Vec::new();
    for case in 0..36u64 {
        let secrets: Vec<[u8; 32]> = (0..1 + case % 3).map(|_| r.bytes()).collect();
        let w = wallet(dir, &secrets);
        // the last cases hold many small outputs, so the fee follows the size
        let many = case >= 32;
        let chain_id = r.bytes();
        let pq: Vec<PqKeys> = w.keys.iter().map(|k| PqKeys::of(&k.secret, &chain_id)).collect();
        // half of the cases spend outputs of post-quantum addresses, some of them next to classic ones
        let mix = case % 2 == 1 && !many;
        let n = if many { 80 + r.below(40) } else { 1 + r.below(12) };
        let utxos: Vec<OwnedUtxo> = (0..n)
            .map(|_| {
                let key = r.below(w.keys.len() as u64) as usize;
                let keyed = mix && r.below(3) > 0;
                OwnedUtxo {
                    outpoint: OutPoint { txid: r.bytes(), index: r.below(300) as u32 },
                    amount: if many { 2_000 + r.below(3) * 500 } else { 1 + r.below(50_000_000_000) },
                    lock_type: if keyed { LOCK_KEYED } else { LOCK_SINGLE },
                    lock_data: if keyed { pq[key].pair_lock } else { w.keys[key].lock_data },
                    height: 1,
                    coinbase: false,
                }
            })
            .collect();
        let total: u64 = utxos.iter().map(|u| u.amount).sum();
        let outs = if many { 1 } else { 1 + r.below(4) };
        // a few cases ask for everything but the fee, or leave a change below the dust limit
        let budget = match case % 5 {
            0 if !many => total.saturating_sub(10_000 + r.below(1_500)),
            _ => total * (10 + r.below(70)) / 100,
        };
        let to: Vec<(Lock, u64)> = (0..outs)
            .map(|_| ((if r.below(3) == 0 { LOCK_KEYED } else { LOCK_SINGLE }, r.bytes()), budget / outs))
            .collect();
        let signer = Signer::with_states(&w, chain_id, 2, &utxos, |_| Ok(None)).unwrap();
        let Ok((tx, s)) = pay_with(&w, &utxos, &to, &chain_id, w.keys[0].lock_data, Some(&signer)) else { continue };
        let classic = s.inputs.iter().all(|u| u.lock_type == LOCK_SINGLE);
        let u: Vec<String> = utxos
            .iter()
            .map(|u| {
                format!(
                    "{{\"txid\":\"{}\",\"index\":{},\"amount\":{},\"locktype\":{},\"lock\":\"{}\"}}",
                    hex(&u.outpoint.txid), u.outpoint.index, u.amount, u.lock_type, hex(&u.lock_data)
                )
            })
            .collect();
        let p: Vec<String> = to
            .iter()
            .map(|((t, l), a)| {
                let address = if *t == LOCK_KEYED { encode_keyed_address("neb", l) } else { encode_address("neb", l) };
                format!("{{\"to\":\"{address}\",\"lock\":\"{}\",\"amount\":\"{a}\"}}", hex(l))
            })
            .collect();
        cases.push(format!(
            "{{\"secrets\":[{}],\"addresses\":[{}],\"pq\":[{}],\"chain\":\"{}\",\"utxos\":[{}],\"payments\":[{}],\"fee\":\"{}\",\"change\":\"{}\",\"txid\":\"{}\",\"size\":{},\"hex\":\"{}\"}}",
            secrets.iter().map(|s| format!("\"{}\"", hex(s))).collect::<Vec<_>>().join(","),
            w.keys.iter().map(|k| format!("\"{}\"", k.address)).collect::<Vec<_>>().join(","),
            pq.iter().map(|k| format!("\"{}\"", encode_keyed_address("neb", &k.pair_lock))).collect::<Vec<_>>().join(","),
            hex(&chain_id), u.join(","), p.join(","), s.fee, s.change, hex(&tx.txid()), tx.encode().len(),
            if classic { hex(&tx.encode()) } else { String::new() }
        ));
    }
    println!("[\n{}\n]", cases.join(",\n"));
}

fn mine(node: &Node, parent: [u8; 32], height: u32, salt: u32, to: [u8; 32], txs: Vec<Transaction>) -> [u8; 32] {
    let reward = subsidy(height);
    let mut all = vec![demo::coinbase(height, to, demo::PROJECT_LOCK, reward - project_share(reward))];
    all.extend(txs);
    let block = demo::block(parent, T0 + 60 * height, 0xC280_0000, salt + height, all);
    let id = block.id();
    node.accept_block(block).expect("connect");
    id
}

fn serve(dir: &std::path::Path) {
    let w = wallet(dir, &[[9u8; 32]]);
    let lock = w.keys[0].lock_data;
    let mut chain = demo::demo_params(T0, demo::PROJECT_LOCK);
    chain.pq_from = Some(1);
    let network = NetworkParams {
        name: "test", magic: [9, 9, 9, 9], p2p_port: 0, work_port: 0, rpc_port: 0, address_prefix: "neb",
        protocol_version: 1, max_peers: 8, user_agent: "neb-test", dataset_names: &[],
        genesis: demo::genesis_to(T0, lock), chain,
    };
    let node = Node::open(NodeConfig { network, data_dir: dir.join("node"), verify_pow: false }).expect("node");
    for h in 1..=101 {
        // five outputs of the key are mature, the rest of the chain pays nobody
        mine(&node, node.tip_id(), h, 5000, if h <= 4 || h == 90 { lock } else { demo::MINER_LOCK }, Vec::new());
    }
    let rpc = node.start_rpc("127.0.0.1:0".parse().unwrap()).expect("rpc");
    println!("ready http://{} {}", rpc.addr, hex(&node.chain_id()));
    let mut salt = 5000;
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut words = line.split_whitespace();
        let word = words.next().unwrap_or("");
        let n: u32 = words.next().and_then(|n| n.parse().ok()).unwrap_or(1);
        match word {
            "mine" => {
                for _ in 0..n {
                    let txs = node.mempool_ids().iter().filter_map(|id| node.mempool_tx(id)).collect();
                    mine(&node, node.tip_id(), node.height() + 1, salt, demo::MINER_LOCK, txs);
                }
            }
            // n blocks leave the best chain for n + 1 empty ones
            "reorg" => {
                salt += 100_000;
                let base = node.height() - n;
                let mut parent = node.block_at(base).expect("block").id();
                for h in base + 1..=base + n + 1 {
                    parent = mine(&node, parent, h, salt, demo::MINER_LOCK, Vec::new());
                }
            }
            "quit" => break,
            _ => {}
        }
        println!("ok {}", node.height());
    }
}

fn main() {
    let dir = std::env::temp_dir().join(format!("neb-paynet-{}", std::process::id()));
    match std::env::args().nth(1).as_deref() {
        Some("vectors") => vectors(&dir),
        _ => serve(&dir),
    }
    let _ = std::fs::remove_dir_all(&dir);
}
