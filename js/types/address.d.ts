/** Lock types: a single Ed25519 key, and a committed key. */
export declare const SINGLE = 1, KEYED = 3;
export type Lock = {
    type: number;
    data: Uint8Array;
};
/** The address of a lock. @param {Lock} lock */
export declare function encodeAddress({ type, data }: Lock): string;
/** The lock an address pays to. Throws when the text is not a NEB address. @param {string} address @returns {Lock} */
export declare function decodeAddress(address: string): Lock;
