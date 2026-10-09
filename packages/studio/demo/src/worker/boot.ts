import initdbWasmUrl from "@demo/pglite-assets/initdb.wasm?url";
import pgliteDataUrl from "@demo/pglite-assets/pglite.data?url";
import pgliteWasmUrl from "@demo/pglite-assets/pglite.wasm?url";
import { PGlite } from "@electric-sql/pglite";
import type { StudioRequest, StudioResponse } from "@senly/studio/runtime";

import {
	DEMO_API_ORIGIN,
	DEMO_APP_NAME,
	DEMO_DATA_URL,
	DEMO_TOKEN,
} from "../protocol";
import type { BootTimings } from "../protocol";
import { createMemoryRedis } from "./memory-redis";
import { createPglitePool } from "./pglite-pool";

type StudioHandler = (
	request: StudioRequest,
	response: StudioResponse,
) => Promise<void>;

export type DemoServices = {
	/** Studio's connector router: what the UI and the reference call. */
	studio: StudioHandler;
	/** The demo instance's own billing API, which the reference playground sends requests to. */
	api: (request: Request) => Promise<Response>;
};

type BootResult = { services: DemoServices; timings: BootTimings };

type Asset = { url: string; bytes: number };

/** Decoded sizes measured at build time, so progress stays honest when the host compresses responses. */
const ASSETS: Asset[] = [
	{ url: pgliteWasmUrl, bytes: __DEMO_ASSET_BYTES__.pgliteWasm },
	{ url: pgliteDataUrl, bytes: __DEMO_ASSET_BYTES__.pgliteData },
	{ url: initdbWasmUrl, bytes: __DEMO_ASSET_BYTES__.initdbWasm },
	{ url: DEMO_DATA_URL, bytes: __DEMO_ASSET_BYTES__.fixture },
];

// Share of the bar each phase fills; the downloads dominate a cold load.
const DOWNLOAD_SHARE = 0.8;
const DATABASE_SHARE = 0.12;

const download = async (
	asset: Asset,
	onBytes: (count: number) => void,
): Promise<Uint8Array<ArrayBuffer>> => {
	const response = await fetch(asset.url);
	if (!response.ok || response.body === null) {
		throw new Error(
			`Loading ${asset.url} failed with HTTP ${response.status}.`,
		);
	}
	const chunks: Uint8Array[] = [];
	let length = 0;
	const reader = response.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		length += value.byteLength;
		onBytes(value.byteLength);
	}
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
};

/**
 * Loads PGlite from the fixture snapshot, boots Senly on it in studio mode, and returns the real Studio
 * connector handler and the instance's API handler. `onProgress` receives 0..1.
 */
export const bootDemo = async (
	onProgress: (progress: number) => void,
): Promise<BootResult> => {
	const started = performance.now();
	// Parsing core and the router overlaps the downloads instead of following them.
	const modules = Promise.all([
		import("@senly/core"),
		import("@senly/studio/runtime"),
	]);

	const expected = ASSETS.reduce((sum, asset) => sum + asset.bytes, 0);
	let received = 0;
	const [pgliteWasm, pgliteData, initdbWasm, fixture] = await Promise.all(
		ASSETS.map((asset) =>
			download(asset, (count) => {
				received += count;
				onProgress(DOWNLOAD_SHARE * Math.min(1, received / expected));
			}),
		),
	);
	const downloaded = performance.now();

	const [pgliteWasmModule, initdbWasmModule] = await Promise.all([
		WebAssembly.compile(pgliteWasm),
		WebAssembly.compile(initdbWasm),
	]);
	const db = await PGlite.create({
		pgliteWasmModule,
		initdbWasmModule,
		fsBundle: new Blob([pgliteData]),
		loadDataDir: new Blob([fixture]),
	});
	const databaseReady = performance.now();
	onProgress(DOWNLOAD_SHARE + DATABASE_SHARE);

	const [{ createSenly }, { createStudioHandler }] = await modules;
	const instance = createSenly({
		appName: DEMO_APP_NAME,
		baseURL: DEMO_API_ORIGIN,
		secret: "senly-studio-docs-demo-secret-not-used-for-anything",
		database: createPglitePool(db) as never,
		redis: createMemoryRedis(),
		// Queues are built but never connect: the stubbed bullmq keeps jobs in memory and no worker runs them.
		queueConnection: { host: "127.0.0.1", port: 6379, lazyConnect: true },
		// Every request comes from the visitor's own tabs, so there are no callers to tell apart.
		rateLimit: { enabled: false },
	});
	await instance.$context;
	const handler = createStudioHandler({
		instance,
		token: DEMO_TOKEN,
		appName: DEMO_APP_NAME,
	});
	const finished = performance.now();
	onProgress(1);

	return {
		services: { studio: handler, api: (request) => instance.handler(request) },
		timings: {
			downloadMs: Math.round(downloaded - started),
			databaseMs: Math.round(databaseReady - downloaded),
			senlyMs: Math.round(finished - databaseReady),
			totalMs: Math.round(finished - started),
			downloadedBytes: received,
		},
	};
};
