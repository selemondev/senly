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

export const dunningScanLeadDays = (offsetsDays: readonly number[]): number =>
	Math.max(0, -(offsetsDays[0] ?? 0));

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
	offsetsDays: readonly number[],
): number =>
	index < offsetsDays.length
		? dueDate + offsetsDays[index]! * SECONDS_PER_DAY
		: graceAt;

const stageForOffset = (offsetDays: number): DunningStage => {
	if (offsetDays < 0) {
		return "upcoming";
	}
	return offsetDays === 0 ? "due" : "overdue";
};

// After missed runs it sends only the latest due stage and skips the rest, never a burst.
export const planDunningAction = (input: {
	dueDate: number;
	attemptCount: number;
	now: number;
	offsetsDays?: readonly number[];
	uncollectibleAfterDays?: number;
}): DunningAction => {
	const { dueDate, attemptCount, now } = input;
	const offsetsDays =
		input.offsetsDays ?? REMINDER_STAGES.map((stage) => stage.offsetDays);
	const uncollectibleAfterDays =
		input.uncollectibleAfterDays ?? UNCOLLECTIBLE_GRACE_DAYS;

	const graceAt = dueDate + uncollectibleAfterDays * SECONDS_PER_DAY;
	if (now >= graceAt) {
		return { kind: "uncollectible" };
	}

	let dueIndex = -1;
	for (let i = 0; i < offsetsDays.length; i++) {
		if (now >= dueDate + offsetsDays[i]! * SECONDS_PER_DAY) {
			dueIndex = i;
		}
	}

	const safeAttemptCount = Math.max(0, attemptCount);

	if (dueIndex < 0 || safeAttemptCount > dueIndex) {
		return {
			kind: "wait",
			nextAttemptAt: scheduledAtFor(
				dueDate,
				graceAt,
				safeAttemptCount,
				offsetsDays,
			),
		};
	}

	const attemptCountAfter = dueIndex + 1;
	return {
		kind: "remind",
		stage: stageForOffset(offsetsDays[dueIndex]!),
		attemptCount: attemptCountAfter,
		nextAttemptAt: scheduledAtFor(
			dueDate,
			graceAt,
			attemptCountAfter,
			offsetsDays,
		),
	};
};
