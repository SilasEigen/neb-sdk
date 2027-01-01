/**
 * @typedef {object} Network
 * @property {string} name
 * @property {string} chainId the id of the genesis block: every signature is bound to it
 */
export type Network = {
    name: string;
    /**
     * the id of the genesis block: every signature is bound to it
     */
    chainId: string;
};
/** @type {Network} */
export declare const MAINNET: Network;
