import type { EngineRequest, EngineResponse } from "./protocol";

export interface SchemaEngine {
	/** Settles only for the latest call; a superseded call's promise never settles. */
	run(source: string): Promise<EngineResponse>;
	dispose(): void;
}

// A schema file can loop forever; the worker is replaced once a loaded worker stops answering.
const HANG_MS = 5000;

interface Pending {
	id: number;
	resolve: (response: EngineResponse) => void;
	timer?: number;
}

/** Spawns the engine worker; call from the browser only. */
export function createSchemaEngine(): SchemaEngine {
	let latest = 0;
	let loaded = false;
	let pending: Pending | undefined;
	let worker = spawn();

	function settle(response: EngineResponse) {
		if (!pending || pending.id !== response.id) return;
		window.clearTimeout(pending.timer);
		const { resolve } = pending;
		pending = undefined;
		resolve(response);
	}

	function fail(id: number, message: string) {
		settle({ id, ok: false, error: { kind: "runtime", message } });
	}

	function spawn(): Worker {
		const next = new Worker(new URL("./engine-worker.ts", import.meta.url), {
			type: "module",
		});
		next.addEventListener("message", (event: MessageEvent<EngineResponse>) => {
			loaded = true;
			settle(event.data);
		});
		next.addEventListener("error", (event) => {
			if (pending) {
				fail(pending.id, event.message || "The schema engine failed to load.");
			}
		});
		return next;
	}

	return {
		run(source) {
			latest += 1;
			const id = latest;
			if (pending) window.clearTimeout(pending.timer);
			return new Promise<EngineResponse>((resolve) => {
				pending = { id, resolve };
				if (loaded) {
					pending.timer = window.setTimeout(() => {
						worker.terminate();
						loaded = false;
						worker = spawn();
						fail(id, "The schema took longer than 5 seconds to run.");
					}, HANG_MS);
				}
				const request: EngineRequest = { id, source };
				worker.postMessage(request);
			});
		},
		dispose() {
			if (pending) window.clearTimeout(pending.timer);
			pending = undefined;
			worker.terminate();
		},
	};
}
