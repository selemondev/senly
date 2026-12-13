import { useActorRef, useSelector } from "@xstate/react";
import { useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { FieldErrorTree } from "./field-errors";
import { useFieldErrors } from "./use-field-errors";
import { writeDialogMachine, writeDialogState } from "./write-dialog-machine";
import type { WriteDialogState } from "./write-dialog-machine";

export type WriteDialogOptions<TValues, TErrors extends FieldErrorTree> = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	dirty: boolean;
	values: TValues;
	check: (values: TValues) => TErrors;
	noErrors: NoInfer<TErrors>;
	resetRequests: () => void;
	subject?: string | null;
	seed?: () => void;
	resume?: () => void;
	clearForm?: () => void;
};

export type WriteDialog<TErrors> = {
	state: WriteDialogState;
	pending: boolean;
	dirty: boolean;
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
	submitted: () => boolean;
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

export const useWriteDialog = <TValues, TErrors extends FieldErrorTree>(
	options: WriteDialogOptions<TValues, TErrors>,
): WriteDialog<TErrors> => {
	const latest = useRef(options);
	const [errors, setErrors] = useFieldErrors(
		options.values,
		options.check,
		options.noErrors,
	);
	const [machine] = useState(() =>
		writeDialogMachine.provide({
			actions: {
				resetRequests: () => latest.current.resetRequests(),
				seed: () => latest.current.seed?.(),
				resume: () => latest.current.resume?.(),
				clearForm: () => latest.current.clearForm?.(),
				clearErrors: () => setErrors(latest.current.noErrors),
				close: () => latest.current.onOpenChange(false),
			},
		}),
	);
	const actor = useActorRef(machine, {
		input: {
			subject: options.subject ?? null,
			seeded: options.seed !== undefined,
		},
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
		submitted: (): boolean => {
			if (!actor.getSnapshot().matches("form")) return false;
			actor.send({ type: "SUBMIT" });
			return true;
		},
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
		dirty: options.dirty,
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
