import type { UseMutationResult } from "@tanstack/react-query";
import { useActorRef, useSelector } from "@xstate/react";
import { useLayoutEffect, useRef, useState } from "react";

import type {
	CancelResult,
	QueryRequest,
	QueryResult,
} from "../../../../../src/lanes/database/contract";
import { sheetPreview } from "./confirm";
import type { ConfirmingWrite } from "./confirm";
import {
	consoleRunMachine,
	consoleRunPendingShown,
	consoleRunRunning,
} from "./run-machine";

export type ConsoleRunOptions = {
	runner: UseMutationResult<QueryResult, Error, QueryRequest>;
	canceller: UseMutationResult<CancelResult, Error, string>;
	onBlank: () => void;
};

export type ConsoleRun = {
	running: boolean;
	pendingShown: boolean;
	canceling: boolean;
	cancelFailed: boolean;
	startedAt: number;
	confirming: ConfirmingWrite | null;
	error: Error | null;
	run: (sql: string) => void;
	cancel: () => void;
	canCancel: () => boolean;
	confirm: () => void;
	dismiss: () => void;
};

export const useConsoleRun = (options: ConsoleRunOptions): ConsoleRun => {
	const latest = useRef(options);
	useLayoutEffect(() => {
		latest.current = options;
	});

	const [machine] = useState(() =>
		consoleRunMachine.provide({
			actions: {
				promptForQuery: () => latest.current.onBlank(),
				sendRun: ({ context, self }) => {
					if (context.request === null) return;
					latest.current.canceller.reset();
					latest.current.runner.mutate(context.request, {
						onSuccess: () => self.send({ type: "SUCCEEDED" }),
						onError: (error) =>
							self.send({
								type: "FAILED",
								error,
								preview: sheetPreview(error),
							}),
					});
				},
				sendCancel: ({ context, self }) => {
					if (context.request === null) return;
					latest.current.canceller.mutate(context.request.runId, {
						onSuccess: (result) =>
							self.send({
								type: "CANCEL_SETTLED",
								cancelled: result.cancelled,
							}),
						onError: () => self.send({ type: "CANCEL_FAILED" }),
					});
				},
			},
		}),
	);
	const actor = useActorRef(machine);
	const snapshot = useSelector(actor, (current) => current);

	const [handlers] = useState(() => ({
		run: (sql: string): void => actor.send({ type: "RUN", sql }),
		cancel: (): void => actor.send({ type: "CANCEL" }),
		canCancel: (): boolean => actor.getSnapshot().can({ type: "CANCEL" }),
		confirm: (): void => actor.send({ type: "CONFIRM" }),
		dismiss: (): void => actor.send({ type: "DISMISS" }),
	}));

	const { context } = snapshot;
	return {
		running: consoleRunRunning(snapshot),
		pendingShown: consoleRunPendingShown(snapshot),
		canceling: context.cancel === "requested",
		cancelFailed: context.cancel === "failed",
		startedAt: context.startedAt,
		confirming: context.confirming,
		error: context.error,
		...handlers,
	};
};
