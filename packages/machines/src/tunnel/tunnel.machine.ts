import { assign, createActor, type SnapshotFrom, setup } from "xstate";

export interface TunnelConnection {
	url: string;
	workerName: string;
	hostname: string;
}

/** What the dev tunnel's `/tunnel/status` route reports. */
export type TunnelStatus =
	| { state: "disabled" }
	| { state: "connecting" }
	| ({ state: "connected" } & TunnelConnection)
	| { state: "error"; message: string };

export type TunnelEvent =
	| { type: "START" }
	| { type: "CONNECTED"; connection: TunnelConnection }
	| { type: "DISCONNECTED" }
	| { type: "FAILED"; message: string };

interface TunnelContext {
	connection: TunnelConnection | null;
	message: string;
}

interface TunnelMachineTypes {
	context?: TunnelContext;
	events?: TunnelEvent;
}

const tunnelMachineTypes: TunnelMachineTypes = {};

export const tunnelMachine = setup({
	types: tunnelMachineTypes,
	actions: {
		storeConnection: assign({
			connection: ({ event }) =>
				event.type === "CONNECTED" ? event.connection : null,
		}),
		storeMessage: assign({
			message: ({ event }) => (event.type === "FAILED" ? event.message : ""),
		}),
	},
}).createMachine({
	id: "tunnel",
	initial: "disabled",
	context: { connection: null, message: "" },
	on: { START: ".connecting" },
	states: {
		disabled: {},
		connecting: {
			on: {
				CONNECTED: { target: "connected", actions: "storeConnection" },
				FAILED: { target: "error", actions: "storeMessage" },
			},
		},
		connected: {
			on: { DISCONNECTED: "connecting" },
		},
		error: {
			on: {
				CONNECTED: { target: "connected", actions: "storeConnection" },
				DISCONNECTED: "connecting",
				FAILED: { target: "error", actions: "storeMessage" },
			},
		},
	},
});

const tunnelStatus = (
	snapshot: SnapshotFrom<typeof tunnelMachine>,
): TunnelStatus => {
	const { connection, message } = snapshot.context;
	if (snapshot.matches("connected") && connection) {
		return { state: "connected", ...connection };
	}
	if (snapshot.matches("connecting")) return { state: "connecting" };
	if (snapshot.matches("error")) return { state: "error", message };
	return { state: "disabled" };
};

export interface TunnelTracker {
	send(event: TunnelEvent): void;
	status(): TunnelStatus;
}

/** Starts a tunnel machine and reads its reported status. */
export const createTunnelTracker = (): TunnelTracker => {
	const actor = createActor(tunnelMachine).start();
	return {
		send: (event) => actor.send(event),
		status: () => tunnelStatus(actor.getSnapshot()),
	};
};
