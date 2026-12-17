import { assign, not, setup, stateIn } from "xstate";
import type { SnapshotFrom } from "xstate";

import type {
	QueryRequest,
	WritePreview,
} from "../../../../../src/lanes/database/contract";
import type { ConfirmingWrite } from "./confirm";

export const PENDING_DELAY_MS = 250;

export const PENDING_HOLD_MS = 400;

export type ConsoleRunEvent =
	| { type: "RUN"; sql: string }
	| { type: "SUCCEEDED" }
	| { type: "FAILED"; error: Error; preview: WritePreview | null }
	| { type: "CANCEL" }
	| { type: "CANCEL_SETTLED"; cancelled: boolean }
	| { type: "CANCEL_FAILED" }
	| { type: "CONFIRM" }
	| { type: "DISMISS" };

export type CancelStatus = "none" | "requested" | "failed";

export type ConsoleRunContext = {
	request: QueryRequest | null;
	startedAt: number;
	cancel: CancelStatus;
	confirming: ConfirmingWrite | null;
	error: Error | null;
};

const RUNNING = "#consoleRun.run.running";

const startRun = (
	sql: string,
	confirmationToken?: string,
): Pick<ConsoleRunContext, "request" | "startedAt" | "cancel"> => ({
	request:
		confirmationToken === undefined
			? { sql, runId: crypto.randomUUID() }
			: { sql, runId: crypto.randomUUID(), confirmationToken },
	startedAt: Date.now(),
	cancel: "none",
});

type ConsoleRunTypes = {
	context: ConsoleRunContext;
	events: ConsoleRunEvent;
};

export const consoleRunMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as ConsoleRunTypes,
	guards: {
		blank: ({ event }) => event.type === "RUN" && event.sql.trim() === "",
		needsConfirmation: ({ event }) =>
			event.type === "FAILED" && event.preview !== null,
		cancelRefused: ({ event }) =>
			event.type === "CANCEL_SETTLED" && !event.cancelled,
		running: stateIn(RUNNING),
		settled: not(stateIn(RUNNING)),
		pendingShown: stateIn("#consoleRun.pending.shown"),
	},
	actions: {
		beginRun: assign(({ event }) =>
			event.type === "RUN" ? startRun(event.sql.trim()) : {},
		),
		beginConfirmedRun: assign(({ context }) =>
			context.confirming === null
				? {}
				: startRun(context.confirming.sql, context.confirming.preview.token),
		),
		holdPreview: assign({
			confirming: ({ context, event }) =>
				event.type === "FAILED" &&
				event.preview !== null &&
				context.request !== null
					? { sql: context.request.sql, preview: event.preview }
					: null,
		}),
		dropPreview: assign({ confirming: null }),
		recordError: assign({
			error: ({ event }) => (event.type === "FAILED" ? event.error : null),
		}),
		clearError: assign({ error: null }),
		markCancelRequested: assign({ cancel: "requested" }),
		markCancelFailed: assign({ cancel: "failed" }),
		clearCancel: assign({ cancel: "none" }),
		promptForQuery: () => {},
		sendRun: () => {},
		sendCancel: () => {},
	},
	delays: {
		showPending: PENDING_DELAY_MS,
		holdPending: PENDING_HOLD_MS,
	},
}).createMachine({
	id: "consoleRun",
	context: {
		request: null,
		startedAt: 0,
		cancel: "none",
		confirming: null,
		error: null,
	},
	type: "parallel",
	states: {
		run: {
			initial: "idle",
			states: {
				idle: {
					on: {
						RUN: [
							{ guard: "blank", actions: "promptForQuery" },
							{ target: "running", actions: "beginRun" },
						],
					},
				},
				running: {
					initial: "active",
					entry: "sendRun",
					on: {
						SUCCEEDED: "idle",
						FAILED: [
							{
								guard: "needsConfirmation",
								target: "confirming",
								actions: "holdPreview",
							},
							{ target: "failed", actions: "recordError" },
						],
					},
					states: {
						active: {
							on: {
								CANCEL: { guard: "pendingShown", target: "canceling" },
							},
						},
						canceling: {
							entry: ["markCancelRequested", "sendCancel"],
							on: {
								CANCEL_SETTLED: {
									guard: "cancelRefused",
									target: "active",
									actions: "clearCancel",
								},
								CANCEL_FAILED: {
									target: "active",
									actions: "markCancelFailed",
								},
							},
						},
					},
				},
				confirming: {
					on: {
						CONFIRM: {
							target: "running",
							actions: ["beginConfirmedRun", "dropPreview"],
						},
						DISMISS: { target: "idle", actions: "dropPreview" },
					},
				},
				failed: {
					exit: "clearError",
					on: {
						RUN: [
							{ guard: "blank", actions: "promptForQuery" },
							{ target: "running", actions: "beginRun" },
						],
					},
				},
			},
		},
		pending: {
			initial: "hidden",
			states: {
				hidden: {
					always: { guard: "running", target: "delaying" },
				},
				delaying: {
					always: { guard: "settled", target: "hidden" },
					after: { showPending: "shown" },
				},
				shown: {
					initial: "held",
					states: {
						held: {
							after: { holdPending: "released" },
						},
						released: {
							always: {
								guard: "settled",
								target: "#consoleRun.pending.hidden",
							},
						},
					},
				},
			},
		},
	},
});

export type ConsoleRunSnapshot = SnapshotFrom<typeof consoleRunMachine>;

export const consoleRunRunning = (snapshot: ConsoleRunSnapshot): boolean =>
	snapshot.matches({ run: "running" });

export const consoleRunPendingShown = (snapshot: ConsoleRunSnapshot): boolean =>
	snapshot.matches({ pending: "shown" });
