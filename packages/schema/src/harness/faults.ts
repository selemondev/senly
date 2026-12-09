// A failed call must leave no trace: a clean retry must match a run with no injected fault.
// Mid-DDL faults need a live server, so they live in the oracle tests.

import { SchemaError } from "@/engine/errors/schema-error";
import type { Violation } from "@/harness/invariants";
import { checkSchema, formatViolations } from "@/harness/invariants";
import { artifacts } from "@/harness/relations";
import type { SchemaSpec } from "@/harness/spec";
import { materialize } from "@/harness/spec";

/** The exception the injector raises. Never produced by the library. */
export class InjectedFault extends Error {
	readonly step: number;
	readonly label: string;
	constructor(step: number, label: string) {
		super(`injected_fault at step ${step} (${label})`);
		this.name = "InjectedFault";
		this.step = step;
		this.label = label;
	}
}

export type FaultMode = "once" | "permanent";

export class FaultInjector {
	private count = 0;
	private fired = false;
	readonly failAt: number;
	readonly mode: FaultMode;
	/** Every step label seen, in order. */
	readonly trace: string[] = [];

	constructor(failAt: number, mode: FaultMode = "once") {
		this.failAt = failAt;
		this.mode = mode;
	}

	/** Total steps the operation took. Only meaningful after it finishes. */
	get steps(): number {
		return this.count;
	}

	get triggered(): boolean {
		return this.fired;
	}

	readonly step = (label: string): void => {
		this.count += 1;
		this.trace.push(label);
		const shouldFail =
			this.mode === "permanent"
				? this.count >= this.failAt
				: this.count === this.failAt && !this.fired;
		if (!shouldFail) return;
		this.fired = true;
		throw new InjectedFault(this.count, label);
	};
}

export interface FaultOutcome {
	failAt: number;
	mode: FaultMode;
	/** False once `failAt` exceeds the step count, which stops the sweep. */
	faulted: boolean;
	/** Set when the operation threw something that is NOT the injected fault. */
	unexpectedError?: string;
	/** Set when recovery did not reproduce the clean run. */
	recoveryFailure?: string;
}

export interface FaultSweep {
	outcomes: FaultOutcome[];
	totalSteps: number;
	failures: FaultOutcome[];
}

const formatUnexpectedError = (cause: unknown): string =>
	cause instanceof Error
		? `${cause.name}: ${cause.message.split("\n")[0] ?? ""}`
		: (String(cause).split("\n")[0] ?? "");

const stableViolations = (violations: readonly Violation[]): string =>
	formatViolations(
		[...violations].sort((a, b) =>
			`${a.id}${a.table}${a.object}`.localeCompare(
				`${b.id}${b.table}${b.object}`,
			),
		),
	);

/** Moves the failure point one step at a time and checks each clean re-run matches an unfaulted one. */
export const sweepCompilationFaults = (
	spec: SchemaSpec,
	mode: FaultMode = "once",
): FaultSweep => {
	const reference = materialize(spec);
	const referenceArtifacts = JSON.stringify(artifacts(spec));
	const referenceViolations = stableViolations(checkSchema(reference));

	const counter = new FaultInjector(Number.POSITIVE_INFINITY);
	materialize(spec, counter.step);
	const totalSteps = counter.steps;

	const outcomes: FaultOutcome[] = [];
	for (let failAt = 1; failAt <= totalSteps + 1; failAt += 1) {
		const injector = new FaultInjector(failAt, mode);
		const outcome: FaultOutcome = { failAt, mode, faulted: false };
		try {
			materialize(spec, injector.step);
		} catch (error) {
			if (error instanceof InjectedFault) {
				outcome.faulted = true;
			} else {
				outcome.faulted = injector.triggered;
				outcome.unexpectedError = formatUnexpectedError(error);
			}
		}

		try {
			const recovered = materialize(spec);
			const recoveredArtifacts = JSON.stringify(artifacts(spec));
			const recoveredViolations = stableViolations(checkSchema(recovered));
			if (recoveredArtifacts !== referenceArtifacts) {
				outcome.recoveryFailure =
					"artifacts after recovery differ from an unfaulted run";
			} else if (recoveredViolations !== referenceViolations) {
				outcome.recoveryFailure =
					"invariant verdict after recovery differs from an unfaulted run";
			}
		} catch (error) {
			outcome.recoveryFailure = `recovery threw: ${String(error)}`;
		}
		outcomes.push(outcome);
		if (!outcome.faulted && failAt > totalSteps) break;
	}

	return {
		outcomes,
		totalSteps,
		failures: outcomes.filter(
			(outcome) => outcome.unexpectedError || outcome.recoveryFailure,
		),
	};
};

/** Injects a second fault while recovering from the first, for every ordered pair, then checks a clean run. */
export const sweepCompoundFaults = (spec: SchemaSpec): FaultSweep => {
	const referenceArtifacts = JSON.stringify(artifacts(spec));
	const counter = new FaultInjector(Number.POSITIVE_INFINITY);
	materialize(spec, counter.step);
	const totalSteps = counter.steps;

	const outcomes: FaultOutcome[] = [];
	for (let first = 1; first <= totalSteps; first += 1) {
		for (let second = 1; second <= totalSteps; second += 1) {
			const outcome: FaultOutcome = {
				failAt: first * 1000 + second,
				mode: "once",
				faulted: false,
			};
			for (const point of [first, second]) {
				const injector = new FaultInjector(point, "once");
				try {
					materialize(spec, injector.step);
				} catch (error) {
					if (error instanceof InjectedFault) outcome.faulted = true;
					else {
						outcome.unexpectedError = formatUnexpectedError(error);
					}
				}
			}
			try {
				if (JSON.stringify(artifacts(spec)) !== referenceArtifacts) {
					outcome.recoveryFailure =
						"artifacts differ after two successive faults";
				}
			} catch (error) {
				outcome.recoveryFailure = `recovery threw: ${String(error)}`;
			}
			outcomes.push(outcome);
		}
	}
	return {
		outcomes,
		totalSteps,
		failures: outcomes.filter(
			(outcome) => outcome.unexpectedError || outcome.recoveryFailure,
		),
	};
};

export interface ErrorChannelReport {
	/** Failures that arrived through the documented `SchemaError` channel. */
	schemaErrors: number;
	/** Failures that arrived as a bare `Error` from a generator or the builder. */
	rawThrows: { message: string; stage: string }[];
}

/** Records whether failures use the documented `SchemaError` channel or escape as raw errors. */
export const observeErrorChannel = (
	specs: readonly SchemaSpec[],
): ErrorChannelReport => {
	const report: ErrorChannelReport = { schemaErrors: 0, rawThrows: [] };
	const record = (stage: string, cause: unknown): void => {
		if (cause instanceof SchemaError) {
			report.schemaErrors += 1;
			return;
		}
		const message = cause instanceof Error ? cause.message : String(cause);
		report.rawThrows.push({
			stage,
			message: message.split("\n")[0] ?? "",
		});
	};

	for (const spec of specs) {
		try {
			materialize(spec);
		} catch (error) {
			record("compile", error);
			continue;
		}
		try {
			artifacts(spec);
		} catch (error) {
			record("generate", error);
		}
	}
	return report;
};
