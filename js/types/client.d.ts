import { Key } from './keys.js';
export type Utxo = import('./tx.js').Utxo;
export type Payment = import('./tx.js').Payment;
export type Lock = import('./address.js').Lock;
export type Recipient = {
    to: string;
    amount: bigint | string;
};
export type Received = {
    txid: string;
    index: number;
    address: string;
    amount: bigint;
    coinbase: boolean;
};
/** @typedef {import('./tx.js').Utxo} Utxo */
/** @typedef {import('./tx.js').Payment} Payment */
/** @typedef {import('./address.js').Lock} Lock */
/** @typedef {{ to: string, amount: bigint | string }} Recipient an amount is a text in NEB ("1.5") or a bigint in base units */
/** @typedef {{ txid: string, index: number, address: string, amount: bigint, coinbase: boolean }} Received */
/** The node that serves the public explorer. */
export declare const PUBLIC_NODE = "https://rpc.neuralenginebyte.org";
/** A node refuses a reorganization of more than 60 blocks, so a block under 60 others is final. */
export declare const FINAL = 61;
/** The node answered with an error: the request was read and refused. */
export declare class RpcError extends Error {
    code: number;
    /** @param {string} method @param {number} code @param {string} message */
    constructor(method: string, code: number, message: string);
}
export declare class Client {
    #private;
    url: string;
    network: import("./network.js").Network;
    timeout: number;
    /**
     * @param {string} [url] the JSON-RPC address of a node. It tells you your balance and who paid you: for real money, run yours.
     * @param {{ network?: import('./network.js').Network, timeout?: number }} [options]
     */
    constructor(url?: string, { network, timeout }?: {
        network?: import('./network.js').Network;
        timeout?: number;
    });
    /** One call to the node. @param {string} method @param {unknown[]} [params] @returns {Promise<any>} */
    rpc(method: string, params?: unknown[]): Promise<any>;
    /** The height of the newest block. @returns {Promise<number>} */
    height(): Promise<number>;
    /**
     * The balance of an address, or of both addresses of a key, in base units. Payments that no block holds yet are not
     * counted. `immature` is mined coins that wait for their 100 blocks.
     * @param {string | Key} who
     * @returns {Promise<{ spendable: bigint, immature: bigint, height: number }>}
     */
    balance(who: string | Key): Promise<{
        spendable: bigint;
        immature: bigint;
        height: number;
    }>;
    /**
     * Builds and signs a payment without sending it. The change goes to the post-quantum address of the first key,
     * unless `change` names another address.
     * @param {Key | Key[]} from
     * @param {Recipient | Recipient[]} to
     * @param {{ change?: string }} [options]
     * @returns {Promise<Payment>}
     */
    prepare(from: Key | Key[], to: Recipient | Recipient[], { change }?: {
        change?: string;
    }): Promise<Payment>;
    /**
     * Hands a signed payment to the node. Sending the same payment again is safe: it has one txid and its coins move once.
     * Once a block holds it the node refuses it, with an RpcError.
     * @param {Pick<Payment, 'txid' | 'hex'>} payment
     * @returns {Promise<string>} the txid
     */
    send(payment: Pick<Payment, 'txid' | 'hex'>): Promise<string>;
    /**
     * Prepares and sends a payment; payments of one client go one after the other. When the sending fails, the error
     * has the signed `payment`: send that one again, a new one could pay twice.
     * @param {Key | Key[]} from
     * @param {Recipient | Recipient[]} to
     * @param {{ change?: string }} [options]
     * @returns {Promise<Payment>}
     */
    pay(from: Key | Key[], to: Recipient | Recipient[], options?: {
        change?: string;
    }): Promise<Payment>;
    /**
     * Waits for blocks and gives, for each, the payments to `addresses`. Save `height` once you handled a block, and
     * start again from `height + 1`.
     * @param {string | string[] | Set<string>} addresses an address you add to the array or the Set counts from the next block on
     * @param {{ from?: number, confirmations?: number, poll?: number, signal?: AbortSignal }} [options] `from` is the next block by default, `confirmations` is 61: final
     * @returns {AsyncGenerator<{ height: number, id: string, time: number, payments: Received[] }, void, void>}
     */
    watch(addresses: string | string[] | Set<string>, options?: {
        from?: number;
        confirmations?: number;
        poll?: number;
        signal?: AbortSignal;
    }): AsyncGenerator<{
        height: number;
        id: string;
        time: number;
        payments: Received[];
    }, void, void>;
    /**
     * Waits until a payment has `confirmations` and gives its block.
     * @param {Payment} payment
     * @param {{ confirmations?: number, poll?: number, signal?: AbortSignal }} [options]
     */
    wait(payment: Payment, options?: {
        confirmations?: number;
        poll?: number;
        signal?: AbortSignal;
    }): Promise<{
        height: number;
        id: string;
    }>;
}
