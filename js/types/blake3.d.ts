/** @param {Uint8Array} data @returns {Uint8Array} 32 bytes */
export declare const blake3: (data: Uint8Array) => Uint8Array;
/** The key derivation mode of BLAKE3. @param {string} context @param {Uint8Array} material @returns {Uint8Array} 32 bytes */
export declare const deriveKey: (context: string, material: Uint8Array) => Uint8Array;
