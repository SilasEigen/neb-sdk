/** The public key and the signature of such a pair, in bytes. */
export declare const PAIR_KEY_BYTES: number, PAIR_SIGNATURE_BYTES: number;
/**
 * One 32-byte secret and its two addresses, the same as those of `neb-wallet` for that secret.
 *
 * `address` is post-quantum: an Ed25519 signature and an ML-DSA-65 signature spend it together. `classicAddress` is
 * spent by an Ed25519 signature alone.
 */
export declare class Key {
    #private;
    pairPublic: Uint8Array<ArrayBuffer>;
    /** What a lock holds of the post-quantum key. */
    commitment: Uint8Array<ArrayBufferLike>;
    chainId: string;
    address: string;
    /** @type {import('./address.js').Lock} the lock of the classic address */
    single: import('./address.js').Lock;
    classicAddress: string;
    /** @param {Uint8Array} secret @param {import('./network.js').Network} network */
    constructor(secret: Uint8Array, network: import('./network.js').Network);
    /** A new key from the random generator of the system. */
    static generate(network?: import("./network.js").Network): Key;
    /** The key of a secret written in 64 hexadecimal characters. @param {string} secret */
    static fromSecret(secret: string, network?: import("./network.js").Network): Key;
    /** The secret in hexadecimal. Whoever holds it can spend the coins of both addresses. */
    secret(): string;
    /** The 96-byte witness of a classic address. @param {Uint8Array} message */
    signSingle(message: Uint8Array): Uint8Array<ArrayBuffer>;
    /** The witness that spends a lock held by the post-quantum key. @param {Uint8Array} message */
    signPair(message: Uint8Array): Uint8Array<ArrayBuffer>;
    /** The secret stays out of logs and of JSON. */
    toJSON(): {
        address: string;
        classicAddress: string;
    };
}
