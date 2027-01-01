/** @param {Uint8Array} b */
export declare const hex: (b: Uint8Array) => string;
/** @param {string} s @param {number} [length] the number of bytes it must hold */
export declare function unhex(s: string, length?: number): Uint8Array<ArrayBuffer>;
/** @param {...Uint8Array} parts */
export declare function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer>;
/** `v` as `size` little-endian bytes. @param {bigint | number} v @param {number} size */
export declare function le(v: bigint | number, size: number): Uint8Array<ArrayBuffer>;
/** @param {number} n */
export declare const varint: (n: number) => Uint8Array<ArrayBuffer>;
/** @param {string} tag @param {...Uint8Array} parts */
export declare const tagged: (tag: string, ...parts: Uint8Array[]) => Uint8Array<ArrayBufferLike>;
/** Reads a byte string from the front. */
export declare class Reader {
    data: Uint8Array<ArrayBufferLike>;
    at: number;
    /** @param {Uint8Array} data */
    constructor(data: Uint8Array);
    /** @param {number} n */
    take(n: number): Uint8Array<ArrayBufferLike>;
    /** @param {number} size */
    uint(size: number): bigint;
    varint(): number;
}
