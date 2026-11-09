import { useActorRef, useSelector } from "@xstate/react";
import { useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { writeDialogMachine, writeDialogState } from "./write-dialog-machine";
import type { WriteDialogState } from "./write-dialog-machine";

export type WriteDialogOptions<TErrors> = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	dirty: boolean;
	noErrors: TErrors;
	resetRequests: () => void;
	subject?: string | null;
	seed?: () => void;
	resume?: () => void;
	clearForm?: () => void;
	keepErrors?: boolean;
};

export type WriteDialog<TErrors> = {
	state: WriteDialogState;
	pending: boolean;
	ownsWrite: boolean;
	idempotencyKey: string;
	errors: TErrors;
	setErrors: Dispatch<SetStateAction<TErrors>>;
	sheet: { open: boolean; onOpenChange: (open: boolean) => void };
	discardGuard: {
		open: boolean;
		onOpenChange: (open: boolean) => void;
		onDiscard: () => void;
	};
	edited: () => void;
	dismissFailure: () => void;
	submitted: () => void;
	succeeded: (shown?: () => void) => void;
	failed: (failure?: { freshKey?: boolean; shown?: () => void }) => void;
};

const PENDING: Record<WriteDialogState, boolean> = {
	closed: false,
	editing: false,
	failed: false,
	confirmingDiscard: false,
	submitting: true,
	background: true,
	waiting: true,
};

export const useWriteDialog = <TErrors>(
	options: WriteDialogOptions<TErrors>,
): WriteDialog<TErrors> => {
	const latest = useRef(options);
	const [errors, setErrors] = useState(options.noErrors);
	const [machine] = useState(() =>
		writeDialogMachine.provide({
			actions: {
				resetRequests: () => latest.current.resetRequests(),
				seed: () => latest.current.seed?.(),
				resume: () => latest.current.resume?.(),
				clearForm: () => latest.current.clearForm?.(),
				clearErrors: ({ event }) => {
					if (
						latest.current.keepErrors === true &&
						(event.type === "OPENED" || event.type === "CLOSE")
					) {
						return;
					}
					setErrors(latest.current.noErrors);
				},
				close: () => latest.current.onOpenChange(false),
			},
		}),
	);
	const actor = useActorRef(machine, {
		input: { subject: options.subject ?? null },
	});
	const snapshot = useSelector(actor, (current) => current);
	const { open, subject = null } = options;

	useLayoutEffect(() => {
		latest.current = options;
	});

	useLayoutEffect(() => {
		actor.send(open ? { type: "OPENED", subject } : { type: "CLOSED" });
	}, [actor, open, subject]);

	const [handlers] = useState(() => ({
		sheet: (next: boolean): void => {
			if (next) {
				latest.current.onOpenChange(true);
				return;
			}
			actor.send({ type: "CLOSE", dirty: latest.current.dirty });
		},
		discardGuard: (next: boolean): void => {
			if (!next) actor.send({ type: "KEEP_EDITING" });
		},
		discard: (): void => actor.send({ type: "DISCARD" }),
		edited: (): void => actor.send({ type: "EDIT" }),
		dismissFailure: (): void => actor.send({ type: "DISMISS_FAILURE" }),
		submitted: (): void => actor.send({ type: "SUBMIT" }),
		succeeded: (shown?: () => void): void =>
			actor.send({ type: "SUCCEED", shown }),
		failed: (failure?: { freshKey?: boolean; shown?: () => void }): void =>
			actor.send({
				type: "FAIL",
				freshKey: failure?.freshKey === true,
				shown: failure?.shown,
			}),
	}));

	const state = writeDialogState(snapshot);
	const { context } = snapshot;
	return {
		state,
		pending: PENDING[state],
		ownsWrite: context.writing === subject,
		idempotencyKey: context.idempotencyKey,
		errors,
		setErrors,
		sheet: { open, onOpenChange: handlers.sheet },
		discardGuard: {
			open: state === "confirmingDiscard",
			onOpenChange: handlers.discardGuard,
			onDiscard: handlers.discard,
		},
		edited: handlers.edited,
		dismissFailure: handlers.dismissFailure,
		submitted: handlers.submitted,
		succeeded: handlers.succeeded,
		failed: handlers.failed,
	};
};
