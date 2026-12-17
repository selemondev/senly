/// <reference types="vite/client" />

declare const __DEMO_ASSET_BYTES__: {
	pgliteWasm: number;
	pgliteData: number;
	initdbWasm: number;
	fixture: number;
};

declare const __DEMO_WORKER_URL__: string;

declare module "@demo/pg-types" {
	import type { types as pgTypes } from "pg";
	const types: typeof pgTypes;
	export default types;
}
