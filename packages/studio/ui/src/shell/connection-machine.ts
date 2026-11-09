import { assign, setup } from "xstate";
import type { SnapshotFrom } from "xstate";

import type { Handshake } from "../lib/connector";

export type ConnectionEvent =
	| { type: "HANDSHAKE_SUCCEEDED"; handshake: Handshake; at: number }
	| { type: "HANDSHAKE_FAILED"; error: Error; at: number };

export type ConnectionContext = {
	handshake: Handshake | null;
	error: Error | null;
	at: number | null;
};

export type ConnectionInput = {
	handshake: Handshake | null;
	error: Error | null;
	at: number | null;
};

export type HandshakeResult = {
	data: Handshake | undefined;
	error: Error | null;
	dataUpdatedAt: number;
	errorUpdatedAt: number;
};

export const handshakeEvent = (
	result: HandshakeResult,
): ConnectionEvent | null => {
	if (result.error !== null) {
		return {
			type: "HANDSHAKE_FAILED",
			error: result.error,
			at: result.errorUpdatedAt,
		};
	}
	if (result.data !== undefined) {
		return {
			type: "HANDSHAKE_SUCCEEDED",
			handshake: result.data,
			at: result.dataUpdatedAt,
		};
	}
	return null;
};

export const connectionInput = (result: HandshakeResult): ConnectionInput => {
	const event = handshakeEvent(result);
	return {
		handshake: result.data ?? null,
		error: result.error,
		at: event === null ? null : event.at,
	};
};
export const connectionMachine = setup({
	types: {} as {
		context: ConnectionContext;
		events: ConnectionEvent;
		input: ConnectionInput;
	},
	guards: {
		lostConnection: ({ context }) =>
			context.handshake !== null && context.error !== null,
		hasHandshake: ({ context }) => context.handshake !== null,
		hasError: ({ context }) => context.error !== null,
	},
	actions: {
		storeHandshake: assign({
			handshake: ({ context, event }) =>
				event.type === "HANDSHAKE_SUCCEEDED"
					? event.handshake
					: context.handshake,
			error: ({ context, event }) =>
				event.type === "HANDSHAKE_SUCCEEDED" ? null : context.error,
			at: ({ event }) => event.at,
		}),
		storeError: assign({
			error: ({ context, event }) =>
				event.type === "HANDSHAKE_FAILED" ? event.error : context.error,
			at: ({ event }) => event.at,
		}),
	},
}).createMachine({
	id: "connection",
	context: ({ input }) => ({
		handshake: input.handshake,
		error: input.error,
		at: input.at,
	}),
	initial: "resolving",
	states: {
		resolving: {
			always: [
				{ guard: "lostConnection", target: "disconnected" },
				{ guard: "hasHandshake", target: "connected" },
				{ guard: "hasError", target: "failed" },
				{ target: "connecting" },
			],
		},
		connecting: {
			on: {
				HANDSHAKE_SUCCEEDED: { target: "connected", actions: "storeHandshake" },
				HANDSHAKE_FAILED: { target: "failed", actions: "storeError" },
			},
		},
		failed: {
			on: {
				HANDSHAKE_SUCCEEDED: { target: "connected", actions: "storeHandshake" },
				HANDSHAKE_FAILED: { actions: "storeError" },
			},
		},
		connected: {
			on: {
				HANDSHAKE_SUCCEEDED: { actions: "storeHandshake" },
				HANDSHAKE_FAILED: { target: "disconnected", actions: "storeError" },
			},
		},
		disconnected: {
			on: {
				HANDSHAKE_SUCCEEDED: { target: "connected", actions: "storeHandshake" },
				HANDSHAKE_FAILED: { actions: "storeError" },
			},
		},
	},
});

export type ConnectionState =
	| "connecting"
	| "failed"
	| "connected"
	| "disconnected";

export const connectionState = (
	snapshot: SnapshotFrom<typeof connectionMachine>,
): ConnectionState => {
	if (snapshot.matches("failed")) return "failed";
	if (snapshot.matches("connected")) return "connected";
	if (snapshot.matches("disconnected")) return "disconnected";
	return "connecting";
};
