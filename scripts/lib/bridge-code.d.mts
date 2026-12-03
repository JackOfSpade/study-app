/** The folder the relay's code is loaded from (`scripts/`). */
export declare const BRIDGE_CODE_DIRECTORY: string;

/** One digest of every code file under `directory` (default `scripts/`). */
export declare function bridgeCodeHash(directory?: string): string;
