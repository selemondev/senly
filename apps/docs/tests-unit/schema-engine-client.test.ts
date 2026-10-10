import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	createSchemaEngine,
	type EngineWorkerHandlers,
	HANG_MS,
	LOAD_MS,
	type SpawnEngineWorker,
} from "../src/components/schema/playground/engine-client";
import type {
	EngineRequest,
	EngineResponse,
} from "../src/components/schema/playground/protocol";

interface FakeWorker {
	handlers: EngineWorkerHandlers;
	requests: EngineRequest[];
	terminated: boolean;
	ready(): void;
	answer(request: EngineRequest): void;
}

const answerFor = (request: EngineRequest): EngineResponse => ({
	id: request.id,
	ok: true,
	postgres: `-- ${request.source}`,
	mysql: `-- ${request.source}`,
	migration: { statements: [], refusals: [], upToDate: true },
	ms: 1,
});

let workers: FakeWorker[];
const spawn: SpawnEngineWorker = (handlers) => {
	const worker: FakeWorker = {
		handlers,
		requests: [],
		terminated: false,
		ready: () => handlers.message({ ready: true }),
		answer: (request) => handlers.message(answerFor(request)),
	};
	workers.push(worker);
	return {
		postMessage: (request) => worker.requests.push(request),
		terminate: () => {
			worker.terminated = true;
		},
	};
};

/** Records a promise's outcome so a test can tell "settled" from "still pending". */
const track = (promise: Promise<EngineResponse>) => {
	const state: { response?: EngineResponse } = {};
	void promise.then((response) => {
		state.response = response;
	});
	return state;
};

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
	vi.useFakeTimers();
	workers = [];
});

afterEach(() => {
	vi.useRealTimers();
});

describe("createSchemaEngine", () => {
	it("answers the latest call and drops a superseded one", async () => {
		const engine = createSchemaEngine(spawn);
		const worker = workers[0]!;
		worker.ready();
		const first = track(engine.run("a"));
		const second = track(engine.run("b"));
		expect(worker.requests.map((request) => request.source)).toEqual(["a"]);

		worker.answer(worker.requests[0]!);
		expect(worker.requests.map((request) => request.source)).toEqual([
			"a",
			"b",
		]);
		worker.answer(worker.requests[1]!);
		await flush();
		expect(second.response).toMatchObject({ ok: true, postgres: "-- b" });
		expect(first.response).toBeUndefined();
	});

	it("times out a first run that never finishes, then runs the fix on a new worker", async () => {
		const engine = createSchemaEngine(spawn);
		workers[0]!.ready();
		const looping = track(engine.run("while (true) {}"));
		await vi.advanceTimersByTimeAsync(HANG_MS);
		expect(looping.response).toEqual({
			id: 1,
			ok: false,
			error: {
				kind: "runtime",
				message: "The schema took longer than 5 seconds to run.",
			},
		});
		expect(workers[0]!.terminated).toBe(true);
		expect(workers).toHaveLength(2);

		const fixed = track(engine.run("fixed"));
		workers[1]!.ready();
		workers[1]!.answer(workers[1]!.requests[0]!);
		await flush();
		expect(fixed.response).toMatchObject({ ok: true, postgres: "-- fixed" });
	});

	it("gives a loading worker the load deadline, then the run deadline once it is ready", async () => {
		const engine = createSchemaEngine(spawn);
		const pending = track(engine.run("while (true) {}"));
		await vi.advanceTimersByTimeAsync(HANG_MS);
		expect(pending.response).toBeUndefined();

		workers[0]!.ready();
		await vi.advanceTimersByTimeAsync(HANG_MS - 1);
		expect(pending.response).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(pending.response).toMatchObject({
			ok: false,
			error: { message: "The schema took longer than 5 seconds to run." },
		});
	});

	it("reports a worker that never loads", async () => {
		const engine = createSchemaEngine(spawn);
		const pending = track(engine.run("a"));
		await vi.advanceTimersByTimeAsync(LOAD_MS);
		expect(pending.response).toMatchObject({
			ok: false,
			error: { message: "The schema engine took too long to load." },
		});
	});

	it("times out a source that still loops on the replacement worker", async () => {
		const engine = createSchemaEngine(spawn);
		workers[0]!.ready();
		void engine.run("while (true) {}");
		await vi.advanceTimersByTimeAsync(HANG_MS);
		const again = track(engine.run("while (true) {}"));
		workers[1]!.ready();
		await vi.advanceTimersByTimeAsync(HANG_MS);
		expect(again.response).toMatchObject({ ok: false });
		expect(workers).toHaveLength(3);
	});

	it("runs a newer call on a fresh worker when the older one hangs", async () => {
		const engine = createSchemaEngine(spawn);
		workers[0]!.ready();
		const hung = track(engine.run("while (true) {}"));
		const newer = track(engine.run("valid"));
		await vi.advanceTimersByTimeAsync(HANG_MS);
		expect(workers).toHaveLength(2);
		expect(workers[1]!.requests).toEqual([{ id: 2, source: "valid" }]);

		workers[1]!.ready();
		workers[1]!.answer(workers[1]!.requests[0]!);
		await flush();
		expect(newer.response).toMatchObject({ ok: true, postgres: "-- valid" });
		expect(hung.response).toBeUndefined();
	});

	it("runs a request again on a fresh worker when an earlier run left the old one looping", async () => {
		const engine = createSchemaEngine(spawn);
		const old = workers[0]!;
		old.ready();
		void engine.run("schedules a callback that loops");
		old.answer(old.requests[0]!);
		const next = track(engine.run("valid"));
		await vi.advanceTimersByTimeAsync(HANG_MS);
		expect(old.terminated).toBe(true);
		expect(next.response).toBeUndefined();
		expect(workers[1]!.requests).toEqual([{ id: 2, source: "valid" }]);

		workers[1]!.ready();
		workers[1]!.answer(workers[1]!.requests[0]!);
		await flush();
		expect(next.response).toMatchObject({ ok: true, postgres: "-- valid" });
	});

	it("fails a retried request that also hangs the fresh worker", async () => {
		const engine = createSchemaEngine(spawn);
		workers[0]!.ready();
		void engine.run("a");
		workers[0]!.answer(workers[0]!.requests[0]!);
		const looping = track(engine.run("while (true) {}"));
		await vi.advanceTimersByTimeAsync(HANG_MS);
		workers[1]!.ready();
		await vi.advanceTimersByTimeAsync(HANG_MS);
		expect(looping.response).toEqual({
			id: 2,
			ok: false,
			error: {
				kind: "runtime",
				message: "The schema took longer than 5 seconds to run.",
			},
		});
		expect(workers[1]!.requests).toEqual([
			{ id: 2, source: "while (true) {}" },
		]);
		expect(workers[1]!.terminated).toBe(true);
	});

	it("starts a new worker after one fails to load", async () => {
		const engine = createSchemaEngine(spawn);
		workers[0]!.handlers.error("Failed to fetch the engine.");
		expect(workers[0]!.terminated).toBe(true);

		const pending = track(engine.run("a"));
		expect(workers).toHaveLength(2);
		workers[1]!.ready();
		workers[1]!.answer(workers[1]!.requests[0]!);
		await flush();
		expect(pending.response).toMatchObject({ ok: true, postgres: "-- a" });
	});

	it("fails the waiting call when the worker crashes", async () => {
		const engine = createSchemaEngine(spawn);
		const pending = track(engine.run("a"));
		workers[0]!.handlers.error("Failed to fetch the engine.");
		await flush();
		expect(pending.response).toEqual({
			id: 1,
			ok: false,
			error: { kind: "runtime", message: "Failed to fetch the engine." },
		});
	});

	it("ignores messages from a replaced worker", async () => {
		const engine = createSchemaEngine(spawn);
		const old = workers[0]!;
		old.ready();
		void engine.run("while (true) {}");
		await vi.advanceTimersByTimeAsync(HANG_MS);
		const next = track(engine.run("b"));
		old.answer({ id: 2, source: "stale" });
		await flush();
		expect(next.response).toBeUndefined();
	});

	it("stops after dispose", async () => {
		const engine = createSchemaEngine(spawn);
		engine.dispose();
		expect(workers[0]!.terminated).toBe(true);
		void engine.run("a");
		await vi.advanceTimersByTimeAsync(LOAD_MS);
		expect(workers).toHaveLength(1);
	});
});
