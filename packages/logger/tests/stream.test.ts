import type { WideEvent } from "evlog";
import { afterEach, describe, expect, it } from "vitest";

import {
	createLogStream,
	getDefaultLogStream,
	getRecentLogs,
	setDefaultLogStream,
	subscribeToLogs,
} from "../src/stream.js";

const event = (
	action: string,
	level: WideEvent["level"] = "info",
): WideEvent => ({
	action,
	environment: "test",
	level,
	service: "logger-tests",
	timestamp: "2026-08-28T00:00:00.000Z",
});

afterEach(() => {
	setDefaultLogStream(createLogStream());
});

describe("createLogStream", () => {
	it("filters events and retains the configured recent history", () => {
		const stream = createLogStream({
			buffer: 2,
			filter: (entry) => entry.level !== "debug",
		});

		stream.drain(event("ignored", "debug"));
		stream.drain(event("first"));
		stream.drain(event("second"));
		stream.drain(event("third", "error"));

		expect(stream.recent().map((entry) => entry.action)).toEqual([
			"second",
			"third",
		]);
		expect(stream.recent((entry) => entry.level === "error")).toEqual([
			event("third", "error"),
		]);
	});

	it("applies subscriber filters and unsubscribes listeners", () => {
		const stream = createLogStream();
		const actions: unknown[] = [];
		const unsubscribe = stream.subscribe(
			(entry) => {
				actions.push(entry.action);
			},
			{ filter: (entry) => entry.level === "error" },
		);

		stream.drain(event("ignored"));
		stream.drain(event("captured", "error"));
		unsubscribe();
		stream.drain(event("after-unsubscribe", "error"));

		expect(actions).toEqual(["captured"]);
	});

	it("delivers live events through independent async iterators", async () => {
		const stream = createLogStream();
		const iterator = stream[Symbol.asyncIterator]();
		const nextEvent = iterator.next();

		stream.drain(event("live"));

		await expect(nextEvent).resolves.toEqual({
			done: false,
			value: event("live"),
		});
		await iterator.return?.();
	});
});

describe("default log stream", () => {
	it("routes helper subscriptions and recent history through the replacement", () => {
		const stream = createLogStream();
		const actions: unknown[] = [];
		setDefaultLogStream(stream);
		const unsubscribe = subscribeToLogs((entry) => {
			actions.push(entry.action);
		});

		getDefaultLogStream().drain(event("default"));
		unsubscribe();

		expect(actions).toEqual(["default"]);
		expect(getRecentLogs()).toEqual([event("default")]);
	});
});
