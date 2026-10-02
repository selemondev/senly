// Stays DB-free so stage selection is unit-testable; dunning posts nothing to the ledger (cash basis).

const SECONDS_PER_DAY = 86_400;

/** The array index is the attempt number persisted to `invoices.attempt_count`. */
export const REMINDER_STAGES = [
	{ offsetDays: -3, stage: "upcoming" },
	{ offsetDays: 0, stage: "due" },
	{ offsetDays: 3, stage: "overdue" },
] as const;

export type DunningStage = (typeof REMINDER_STAGES)[number]["stage"];

/** Must sit at or after the last reminder offset so every stage fires before the invoice is abandoned. */
export const UNCOLLECTIBLE_GRACE_DAYS = 7;

/** Derived from the first stage offset so the scan window and the cadence cannot drift apart. */
export const DUNNING_SCAN_LEAD_DAYS = Math.max(
	0,
	-REMINDER_STAGES[0].offsetDays,
);

export type DunningAction =
	| { kind: "uncollectible" }
	| {
			kind: "remind";
			stage: DunningStage;
			/** Persisted to `invoices.attempt_count` so a re-run knows this stage is already sent. */
			attemptCount: number;
			/** Unix seconds; persisted for observability only, since the scan keys off `due_date`. */
			nextAttemptAt: number;
	  }
	| { kind: "wait"; nextAttemptAt: number };

const scheduledAtFor = (
	dueDate: number,
	graceAt: number,
	index: number,
): number =>
	index < REMINDER_STAGES.length
		? dueDate + REMINDER_STAGES[index]!.offsetDays * SECONDS_PER_DAY
		: graceAt;

/** After missed runs it sends only the latest due stage, never a burst, and skips `attemptCount` past the rest. */
export const planDunningAction = (input: {
	dueDate: number;
	attemptCount: number;
	now: number;
}): DunningAction => {
	const { dueDate, attemptCount, now } = input;

	const graceAt = dueDate + UNCOLLECTIBLE_GRACE_DAYS * SECONDS_PER_DAY;
	if (now >= graceAt) {
		return { kind: "uncollectible" };
	}

	let dueIndex = -1;
	for (let i = 0; i < REMINDER_STAGES.length; i++) {
		if (now >= dueDate + REMINDER_STAGES[i]!.offsetDays * SECONDS_PER_DAY) {
			dueIndex = i;
		}
	}

	const safeAttemptCount = Math.max(0, attemptCount);

	if (dueIndex < 0 || safeAttemptCount > dueIndex) {
		return {
			kind: "wait",
			nextAttemptAt: scheduledAtFor(dueDate, graceAt, safeAttemptCount),
		};
	}

	const attemptCountAfter = dueIndex + 1;
	return {
		kind: "remind",
		stage: REMINDER_STAGES[dueIndex]!.stage,
		attemptCount: attemptCountAfter,
		nextAttemptAt: scheduledAtFor(dueDate, graceAt, attemptCountAfter),
	};
};
