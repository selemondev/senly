/// <reference types="vite/client" />

/** Decoded byte sizes of the boot downloads, measured when the worker is built. */
declare const __DEMO_ASSET_BYTES__: {
	pgliteWasm: number;
	pgliteData: number;
	initdbWasm: number;
	fixture: number;
};

/** Absolute URL of the worker script the app and the reference share. */
declare const __DEMO_WORKER_URL__: string;
