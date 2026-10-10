import type { EngineRequest, EngineResponse, WorkerMessage } from "./protocol";

export interface SchemaEngine {
	/** Settles only for the latest call; a superseded call's promise never settles. */
	run(source: string): Promise<EngineResponse>;
	dispose(): void;
}

export interface EngineWorker {
	postMessage(request: EngineRequest): void;
	terminate(): void;
}

export interface EngineWorkerHandlers {
	message(data: WorkerMessage): void;
	/** The worker failed to load or crashed. */
	error(message: string): void;
}

export type SpawnEngineWorker = (
	handlers: EngineWorkerHandlers,
) => EngineWorker;

// A schema file can loop forever, so every request the worker runs has a deadline; a worker still loading its
// engine bundle gets the longer one.
export const HANG_MS = 5000;
export const LOAD_MS = 15_000;

const spawnBrowserWorker: SpawnEngineWorker = (handlers) => {
	const worker = new Worker(new URL("./engine-worker.ts", import.meta.url), {
		type: "module",
	});
	worker.addEventListener("message", (event: MessageEvent<WorkerMessage>) =>
		handlers.message(event.data),
	);
	worker.addEventListener("error", (event) =>
		handlers.error(event.message || "The schema engine failed to load."),
	);
	return worker;
};

interface Waiting {
	id: number;
	source: string;
	resolve: (response: EngineResponse) => void;
}

interface Running {
	worker: EngineWorker;
	ready: boolean;
	/** The worker has answered a request, so a later hang may come from a callback that request left behind. */
	answered: boolean;
}

/**
 * Runs schema files in a worker, one at a time. A newer call waits for the running one, and a request that misses
 * its deadline costs the worker: it is replaced and the newest call runs on the replacement. A request that hangs a
 * worker which had already answered earlier runs once more on the replacement, since an earlier run's leftover
 * callback may be what is looping.
 */
export function createSchemaEngine(
	spawn: SpawnEngineWorker = spawnBrowserWorker,
): SchemaEngine {
	let nextId = 0;
	let latest: Waiting | undefined;
	let inFlight:
		| { id: number; timer: ReturnType<typeof setTimeout> }
		| undefined;
	let disposed = false;
	// Counts spawned workers; a replaced worker's late messages carry an old count and are ignored.
	let generation = 0;
	let current: Running | undefined = start();

	function start(): Running {
		generation += 1;
		const spawned = generation;
		const live = () => (spawned === generation ? current : undefined);
		const worker = spawn({
			message(data) {
				const running = live();
				if (running) received(running, data);
			},
			error(message) {
				if (live()) crashed(message);
			},
		});
		return { worker, ready: false, answered: false };
	}

	function stop() {
		if (inFlight) clearTimeout(inFlight.timer);
		inFlight = undefined;
		current?.worker.terminate();
		current = undefined;
	}

	function settle(response: EngineResponse) {
		const waiting = latest;
		latest = undefined;
		waiting?.resolve(response);
	}

	function fail(message: string) {
		if (latest) {
			settle({ id: latest.id, ok: false, error: { kind: "runtime", message } });
		}
	}

	function arm(running: Running, id: number) {
		if (inFlight) clearTimeout(inFlight.timer);
		const timer = setTimeout(
			() => timedOut(running),
			running.ready ? HANG_MS : LOAD_MS,
		);
		inFlight = { id, timer };
	}

	function dispatch() {
		if (disposed || !latest || inFlight) return;
		current ??= start();
		arm(current, latest.id);
		current.worker.postMessage({ id: latest.id, source: latest.source });
	}

	function received(running: Running, data: WorkerMessage) {
		if ("ready" in data) {
			running.ready = true;
			if (inFlight) arm(running, inFlight.id);
			return;
		}
		if (!inFlight || data.id !== inFlight.id) return;
		clearTimeout(inFlight.timer);
		inFlight = undefined;
		running.answered = true;
		if (latest?.id === data.id) settle(data);
		else dispatch();
	}

	function timedOut(running: Running) {
		const hung = inFlight;
		stop();
		current = start();
		if (latest && (latest.id !== hung?.id || running.answered)) {
			dispatch();
			return;
		}
		fail(
			running.ready
				? "The schema took longer than 5 seconds to run."
				: "The schema engine took too long to load.",
		);
	}

	function crashed(message: string) {
		stop();
		fail(message);
	}

	return {
		run(source) {
			nextId += 1;
			const id = nextId;
			return new Promise<EngineResponse>((resolve) => {
				latest = { id, source, resolve };
				dispatch();
			});
		},
		dispose() {
			disposed = true;
			stop();
			latest = undefined;
		},
	};
}
