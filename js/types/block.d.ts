export type Output = {
    amount: bigint;
    lock: import('./address.js').Lock;
};
export type Tx = {
    txid: string;
    coinbase: boolean;
    outputs: Output[];
};
export type Block = {
    id: string;
    parent: string;
    time: number;
    txs: Tx[];
};
/** @param {Uint8Array} raw @returns {Block} */
export declare function readBlock(raw: Uint8Array): Block;
/** The outputs that a transaction spends, as "txid:index". @param {Uint8Array} raw */
export declare function outpointsOf(raw: Uint8Array): string[];
