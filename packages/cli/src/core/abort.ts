import { EXIT, CliError, type Fix, type Row } from "./errors";

export type CancelSignalName = "SIGINT" | "SIGTERM" | "SIGHUP";

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined };

export type CancelData = { readonly [key: string]: JsonValue | undefined };

export interface CancelReport {
	state: string;
	rows?: Row[];
	fix?: Fix;
	data?: CancelData;
}

const NOTHING: CancelReport = { state: "Nothing was changed." };

const IDLE = new AbortController();

let current: AbortController = IDLE;
let report: CancelReport = NOTHING;

export const runSignal = (): AbortSignal => current.signal;

export const reportCancel = (next: CancelReport | undefined): void => {
	report = next ?? NOTHING;
};

export const withRunSignal = (signal: AbortSignal | undefined): AbortSignal =>
	signal === undefined
		? current.signal
		: AbortSignal.any([signal, current.signal]);

const SIGNALS = {
	SIGINT: { reason: "canceled", verb: "Canceled", exit: EXIT.canceled },
	SIGTERM: { reason: "terminated", verb: "Terminated", exit: EXIT.terminated },
	SIGHUP: { reason: "hangup", verb: "Disconnected", exit: EXIT.hangup },
} as const;

export const signalName = (signal: AbortSignal): CancelSignalName =>
	signal.reason === "SIGTERM" || signal.reason === "SIGHUP"
		? signal.reason
		: "SIGINT";

export const cancelError = (signal: AbortSignal = current.signal): CliError => {
	const { reason, verb } = SIGNALS[signalName(signal)];
	return new CliError({
		reason,
		message: `${verb}. ${report.state}`,
		rows: report.rows,
		fix: report.fix,
		data: report.data,
	});
};

export interface RunLifecycle {
	controller: AbortController;
	end: () => void;
}

export const beginRun = (): RunLifecycle => {
	const controller = new AbortController();
	current = controller;
	report = NOTHING;
	const handlers = new Map<CancelSignalName, () => void>();
	for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
		const handler = (): void => {
			if (controller.signal.aborted) {
				process.exit(SIGNALS[name].exit);
			}
			controller.abort(name);
		};
		handlers.set(name, handler);
		process.on(name, handler);
	}
	return {
		controller,
		end: () => {
			for (const [name, handler] of handlers) process.off(name, handler);
			if (current === controller) current = IDLE;
			report = NOTHING;
		},
	};
};
