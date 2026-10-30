const SECONDS_PER_DAY = 86_400;

export const REMINDER_STAGES = [
	{ offsetDays: -3, stage: "upcoming" },
	{ offsetDays: 0, stage: "due" },
	{ offsetDays: 3, stage: "overdue" },
] as const;

export type DunningStage = (typeof REMINDER_STAGES)[number]["stage"];

export const UNCOLLECTIBLE_GRACE_DAYS = 7;

export const DUNNING_SCAN_LEAD_DAYS = Math.max(
	0,
	-REMINDER_STAGES[0].offsetDays,
);

export type DunningAction =
	| { kind: "uncollectible" }
	| {
			kind: "remind";
			stage: DunningStage;
			attemptCount: number;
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

// After missed runs it sends only the latest due stage and skips the rest, never a burst.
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
