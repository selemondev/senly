import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import { ConnectorError } from "../src/lib/connector";
import type { Handshake } from "../src/lib/connector";
import {
	connectionInput,
	connectionMachine,
	connectionState,
	handshakeEvent,
} from "../src/shell/connection-machine";
import type {
	ConnectionInput,
	ConnectionState,
} from "../src/shell/connection-machine";

const HANDSHAKE: Handshake = {
	connectorVersion: "0.4.0",
	protocolVersion: "1.0",
	apiVersion: "2026-10-01",
	appName: "Acme",
	environment: "development",
	readOnly: false,
};

const UNREACHABLE = new ConnectorError("unreachable", "fetch failed");
const UNAUTHORIZED = new ConnectorError("unauthorized", "401", 401);

const NOTHING: ConnectionInput = { handshake: null, error: null, at: null };

const start = (input: ConnectionInput = NOTHING) => {
	const actor = createActor(connectionMachine, { input });
	actor.start();
	const read = () => {
		const snapshot = actor.getSnapshot();
		return { state: connectionState(snapshot), ...snapshot.context };
	};
	const succeed = (at: number, handshake: Handshake = HANDSHAKE) =>
		actor.send({ type: "HANDSHAKE_SUCCEEDED", handshake, at });
	const fail = (at: number, error: Error = UNREACHABLE) =>
		actor.send({ type: "HANDSHAKE_FAILED", error, at });
	return { read, succeed, fail };
};

describe("connection machine", () => {
	it("starts connecting with no handshake and no error", () => {
		expect(start().read()).toEqual({
			state: "connecting",
			handshake: null,
			error: null,
			at: null,
			failures: 0,
		});
	});

	it("moves from connecting to connected on the first handshake", () => {
		const connection = start();
		connection.succeed(10);
		expect(connection.read()).toEqual({
			state: "connected",
			handshake: HANDSHAKE,
			error: null,
			at: 10,
			failures: 0,
		});
	});

	it("moves from connecting to failed and keeps the error", () => {
		const connection = start();
		connection.fail(10);
		expect(connection.read()).toEqual({
			state: "failed",
			handshake: null,
			error: UNREACHABLE,
			at: 10,
			failures: 1,
		});
	});

	it("stays failed across repeated failures with the latest error", () => {
		const connection = start();
		connection.fail(10);
		connection.fail(20, UNAUTHORIZED);
		expect(connection.read()).toMatchObject({
			state: "failed",
			error: UNAUTHORIZED,
			at: 20,
		});
	});

	it("recovers from failed on the next handshake and clears the error", () => {
		const connection = start();
		connection.fail(10);
		connection.succeed(20);
		expect(connection.read()).toEqual({
			state: "connected",
			handshake: HANDSHAKE,
			error: null,
			at: 20,
			failures: 0,
		});
	});

	it("stays connected and takes the newer handshake on each successful poll", () => {
		const connection = start();
		connection.succeed(10);
		const readOnly = { ...HANDSHAKE, readOnly: true };
		connection.succeed(20, readOnly);
		expect(connection.read()).toMatchObject({
			state: "connected",
			handshake: readOnly,
			at: 20,
		});
	});

	it("stays connected through one failed poll and records the error", () => {
		const connection = start();
		connection.succeed(10);
		connection.fail(20);
		expect(connection.read()).toEqual({
			state: "connected",
			handshake: HANDSHAKE,
			error: UNREACHABLE,
			at: 20,
			failures: 1,
		});
	});

	it("moves from connected to disconnected on the second failed poll in a row and keeps the handshake", () => {
		const connection = start();
		connection.succeed(10);
		connection.fail(20);
		connection.fail(30);
		expect(connection.read()).toEqual({
			state: "disconnected",
			handshake: HANDSHAKE,
			error: UNREACHABLE,
			at: 30,
			failures: 2,
		});
	});

	it("starts counting again after a successful poll between two failures", () => {
		const connection = start();
		connection.succeed(10);
		connection.fail(20);
		connection.succeed(30);
		connection.fail(40);
		expect(connection.read()).toMatchObject({
			state: "connected",
			error: UNREACHABLE,
			failures: 1,
		});
	});

	it("stays disconnected across repeated failed polls with the latest error", () => {
		const connection = start();
		connection.succeed(10);
		connection.fail(20);
		connection.fail(30);
		connection.fail(40, UNAUTHORIZED);
		expect(connection.read()).toEqual({
			state: "disconnected",
			handshake: HANDSHAKE,
			error: UNAUTHORIZED,
			at: 40,
			failures: 3,
		});
	});

	it("moves from disconnected back to connected on the next successful poll", () => {
		const connection = start();
		connection.succeed(10);
		connection.fail(20);
		connection.fail(30);
		connection.succeed(40);
		expect(connection.read()).toEqual({
			state: "connected",
			handshake: HANDSHAKE,
			error: null,
			at: 40,
			failures: 0,
		});
	});

	const cached: Array<[ConnectionInput, ConnectionState]> = [
		[NOTHING, "connecting"],
		[{ handshake: HANDSHAKE, error: null, at: 10 }, "connected"],
		[{ handshake: null, error: UNREACHABLE, at: 10 }, "failed"],
		[{ handshake: HANDSHAKE, error: UNREACHABLE, at: 10 }, "connected"],
	];

	it.each(cached)("resolves a cached result %# to %s", (input, state) => {
		expect(start(input).read().state).toBe(state);
	});

	it("ignores the cached result when it arrives again as an event", () => {
		const connection = start({
			handshake: HANDSHAKE,
			error: UNREACHABLE,
			at: 10,
		});
		connection.fail(10);
		expect(connection.read()).toMatchObject({
			state: "connected",
			failures: 1,
		});
		connection.fail(20);
		expect(connection.read()).toMatchObject({
			state: "disconnected",
			failures: 2,
		});
	});

	it("counts a cached failed poll as the first failure", () => {
		const connection = start({
			handshake: HANDSHAKE,
			error: UNREACHABLE,
			at: 10,
		});
		connection.fail(20);
		expect(connection.read()).toMatchObject({
			state: "disconnected",
			failures: 2,
		});
	});
});

describe("handshake query results", () => {
	const result = {
		data: undefined,
		error: null,
		dataUpdatedAt: 0,
		errorUpdatedAt: 0,
	};

	it("sends nothing before any result", () => {
		expect(handshakeEvent(result)).toBeNull();
		expect(connectionInput(result)).toEqual(NOTHING);
	});

	it("reads data without an error as a successful handshake", () => {
		const success = { ...result, data: HANDSHAKE, dataUpdatedAt: 10 };
		expect(handshakeEvent(success)).toEqual({
			type: "HANDSHAKE_SUCCEEDED",
			handshake: HANDSHAKE,
			at: 10,
		});
		expect(connectionInput(success)).toEqual({
			handshake: HANDSHAKE,
			error: null,
			at: 10,
		});
	});

	it("reads an error beside kept data as a failed poll", () => {
		const failedPoll = {
			data: HANDSHAKE,
			error: UNREACHABLE,
			dataUpdatedAt: 10,
			errorUpdatedAt: 20,
		};
		expect(handshakeEvent(failedPoll)).toEqual({
			type: "HANDSHAKE_FAILED",
			error: UNREACHABLE,
			at: 20,
		});
		expect(connectionInput(failedPoll)).toEqual({
			handshake: HANDSHAKE,
			error: UNREACHABLE,
			at: 20,
		});
	});
});
