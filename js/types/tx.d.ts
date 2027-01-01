/** Base units in one NEB. */
export declare const COIN = 100000000n;
/** The fee of a payment; one whose size in bytes is larger pays one base unit per byte. */
export declare const FEE = 10000n;
export type Lock = import('./address.js').Lock;
export type Utxo = {
    txid: string;
    index: number;
    amount: bigint;
    lock: Lock;
    height: number;
    coinbase: boolean;
};
export type LockState = null | {
    closed: true;
} | {
    key: string;
};
export type Payment = {
    txid: string;
    hex: string;
    fee: bigint;
    change: bigint;
    height: number;
};
/** @typedef {import('./address.js').Lock} Lock */
/**
 * An unspent output.
 * @typedef {{ txid: string, index: number, amount: bigint, lock: Lock, height: number, coinbase: boolean }} Utxo
 */
/**
 * What spends a lock: `null` for the Ed25519 key of a classic address, a commitment for the key that took over.
 * @typedef {null | { closed: true } | { key: string }} LockState
 */
/**
 * A signed transaction. Keep it until it is confirmed: sending it again can never pay twice.
 * @typedef {{ txid: string, hex: string, fee: bigint, change: bigint, height: number }} Payment
 */
/** "1.5" NEB in base units. @param {string} text */
export declare function parseAmount(text: string): bigint;
/** Base units as a text in NEB. @param {bigint} units */
export declare function formatAmount(units: bigint): string;
export declare const lockId: (/** @type {Lock} */ l: Lock) => string;
/**
 * Builds and signs a transaction. Nothing is read from a node here.
 * @param {object} p
 * @param {import('./keys.js').Key[]} p.keys
 * @param {Utxo[]} p.utxos the outputs that may be spent
 * @param {{ lock: Lock, amount: bigint }[]} p.payments
 * @param {Lock} p.change where the change goes
 * @param {(lock: Lock) => LockState} [p.state] the state of a lock at the tip
 * @param {number} [p.height]
 * @returns {Payment}
 */
export declare function buildPayment({ keys, utxos, payments, change, state, height }: {
    keys: import('./keys.js').Key[];
    utxos: Utxo[];
    payments: {
        lock: Lock;
        amount: bigint;
    }[];
    change: Lock;
    state?: (lock: Lock) => LockState;
    height?: number;
}): Payment;
