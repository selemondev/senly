import { assign, setup } from "xstate";
import type { SnapshotFrom } from "xstate";

export type WriteDialogEvent =
	| { type: "OPENED"; subject: string | null }
	| { type: "CLOSED" }
	| { type: "CLOSE"; dirty: boolean }
	| { type: "KEEP_EDITING" }
	| { type: "DISCARD" }
	| { type: "EDIT" }
	| { type: "DISMISS_FAILURE" }
	| { type: "SUBMIT" }
	| { type: "SUCCEED"; shown?: () => void }
	| { type: "FAIL"; freshKey: boolean; shown?: () => void };

export type WriteDialogContext = {
	idempotencyKey: string;
	subject: string | null;
	writing: string | null;
	seeded: boolean;
};

const runShown = ({ event }: { event: WriteDialogEvent }): void => {
	if (event.type === "SUCCEED" || event.type === "FAIL") event.shown?.();
};

interface WriteDialogSetupTypes {
	context?: WriteDialogContext;
	events?: WriteDialogEvent;
	input?: { subject: string | null; seeded: boolean };
}

const writeDialogSetupTypes: WriteDialogSetupTypes = {};

export const writeDialogMachine = setup({
	types: writeDialogSetupTypes,
	guards: {
		dirty: ({ event }) => event.type === "CLOSE" && event.dirty,
		freshKey: ({ event }) => event.type === "FAIL" && event.freshKey,
		ownsWrite: ({ context, event }) =>
			event.type === "OPENED" && event.subject === context.writing,
		seeded: ({ context }) => context.seeded,
	},
	actions: {
		rotateKey: assign({ idempotencyKey: () => crypto.randomUUID() }),
		showSubject: assign({
			subject: ({ event }) => (event.type === "OPENED" ? event.subject : null),
		}),
		recordWriting: assign({ writing: ({ context }) => context.subject }),
		runShown,
		resetRequests: () => {},
		seed: () => {},
		resume: () => {},
		clearForm: () => {},
		clearErrors: () => {},
		close: () => {},
	},
}).createMachine({
	id: "writeDialog",
	context: ({ input }) => ({
		idempotencyKey: crypto.randomUUID(),
		subject: input.subject,
		writing: null,
		seeded: input.seeded,
	}),
	initial: "closed",
	states: {
		closed: {
			on: {
				OPENED: {
					target: "form",
					actions: [
						"showSubject",
						"rotateKey",
						"resetRequests",
						"clearErrors",
						"seed",
					],
				},
			},
		},
		form: {
			initial: "editing",
			on: {
				CLOSE: [
					{ guard: "dirty", target: "confirmingDiscard" },
					{ target: "closed", actions: ["clearErrors", "close"] },
				],
				CLOSED: "closed",
				SUBMIT: { target: "submitting", actions: "recordWriting" },
				EDIT: { actions: "rotateKey" },
			},
			states: {
				editing: {},
				failed: {
					on: {
						DISMISS_FAILURE: { target: "editing", actions: "resetRequests" },
					},
				},
				previous: { type: "history" },
			},
		},
		confirmingDiscard: {
			on: {
				KEEP_EDITING: "form.previous",
				DISCARD: {
					target: "closed",
					actions: ["rotateKey", "clearForm", "clearErrors", "close"],
				},
				CLOSED: "closed",
			},
		},
		submitting: {
			on: {
				SUCCEED: [
					{
						guard: "seeded",
						target: "closed",
						actions: ["rotateKey", "close", "runShown"],
					},
					{
						target: "closed",
						actions: ["rotateKey", "clearForm", "close", "runShown"],
					},
				],
				FAIL: [
					{
						guard: "freshKey",
						target: "form.failed",
						actions: ["rotateKey", "runShown"],
					},
					{ target: "form.failed", actions: "runShown" },
				],
				CLOSE: { target: "background", actions: "close" },
				CLOSED: "background",
			},
		},
		background: {
			on: {
				SUCCEED: {
					target: "closed",
					actions: ["rotateKey", "clearForm"],
				},
				FAIL: [
					{ guard: "freshKey", target: "closed", actions: "rotateKey" },
					{ target: "closed" },
				],
				OPENED: [
					{
						guard: "ownsWrite",
						target: "submitting",
						actions: ["showSubject", "resume"],
					},
					{
						target: "waiting",
						actions: ["showSubject", "clearErrors", "seed"],
					},
				],
			},
		},
		waiting: {
			on: {
				SUCCEED: { target: "form", actions: "rotateKey" },
				FAIL: [
					{ guard: "freshKey", target: "form", actions: "rotateKey" },
					{ target: "form" },
				],
				CLOSE: { target: "background", actions: "close" },
				CLOSED: "background",
			},
		},
	},
});

export type WriteDialogState =
	| "closed"
	| "editing"
	| "failed"
	| "confirmingDiscard"
	| "submitting"
	| "background"
	| "waiting";

export const writeDialogState = (
	snapshot: SnapshotFrom<typeof writeDialogMachine>,
): WriteDialogState => {
	if (snapshot.matches({ form: "failed" })) return "failed";
	if (snapshot.matches("form")) return "editing";
	if (snapshot.matches("confirmingDiscard")) return "confirmingDiscard";
	if (snapshot.matches("submitting")) return "submitting";
	if (snapshot.matches("background")) return "background";
	if (snapshot.matches("waiting")) return "waiting";
	return "closed";
};
