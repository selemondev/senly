import {
	UNAVAILABLE_CHECK_RETRY_MS,
	UNAVAILABLE_CHECKS_ALERT_AFTER_MS,
} from "./observe/thresholds";

export { UNAVAILABLE_CHECK_RETRY_MS, UNAVAILABLE_CHECKS_ALERT_AFTER_MS };

export type SourceCheckOutcome =
	| "confirmed"
	| "inconclusive"
	| "unavailable"
	| "failed";

export interface SourceCheck {
	source: string;
	outcome: SourceCheckOutcome;
}

export type SettleCheck =
	| ConfirmedSettleCheck
	| {
			readonly outcome: Exclude<SourceCheckOutcome, "confirmed">;
			readonly sources: readonly string[];
	  };

export class ConfirmedSettleCheck {
	readonly outcome = "confirmed";

	private constructor(readonly sources: readonly string[]) {}

	static readonly fold = (checks: readonly SourceCheck[]): SettleCheck => {
		const sourcesWith = (outcome: SourceCheckOutcome) =>
			checks.flatMap((check) =>
				check.outcome === outcome ? [check.source] : [],
			);
		const failed = sourcesWith("failed");
		if (failed.length > 0) return { outcome: "failed", sources: failed };
		const confirming = sourcesWith("confirmed");
		if (confirming.length > 0) return new ConfirmedSettleCheck(confirming);
		const inconclusive = sourcesWith("inconclusive");
		if (inconclusive.length > 0) {
			return { outcome: "inconclusive", sources: inconclusive };
		}
		return { outcome: "unavailable", sources: sourcesWith("unavailable") };
	};
}

export const foldSettleChecks = ConfirmedSettleCheck.fold;

export function assertConfirmedSettleCheck(
	check: SettleCheck,
): asserts check is ConfirmedSettleCheck {
	if (!(check instanceof ConfirmedSettleCheck)) {
		throw new Error("A receipt settles only after a confirming server check.");
	}
}

export interface SettleCheckCounts {
	first_checked_at: number;
	failed_checks: number;
	unavailable_checks: number;
	unavailable_since: number | null;
	unavailable_alerted: boolean;
}

export const countSettleCheck = (
	counts: SettleCheckCounts | undefined,
	check: SettleCheck,
	at: number,
) => {
	const before: SettleCheckCounts = counts ?? {
		first_checked_at: at,
		failed_checks: 0,
		unavailable_checks: 0,
		unavailable_since: null,
		unavailable_alerted: false,
	};
	if (check.outcome !== "unavailable") {
		return {
			counts: {
				...before,
				failed_checks:
					before.failed_checks + (check.outcome === "confirmed" ? 0 : 1),
				unavailable_since: null,
				unavailable_alerted: false,
			},
			alert: false,
		};
	}
	const since = before.unavailable_since ?? at;
	const alert =
		!before.unavailable_alerted &&
		at - since >= UNAVAILABLE_CHECKS_ALERT_AFTER_MS;
	return {
		counts: {
			...before,
			unavailable_checks: before.unavailable_checks + 1,
			unavailable_since: since,
			unavailable_alerted: before.unavailable_alerted || alert,
		},
		alert,
	};
};
