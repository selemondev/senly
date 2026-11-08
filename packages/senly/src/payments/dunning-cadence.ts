const SECONDS_PER_DAY = 86_400;

const LAST_REMINDER_LEAD_SECONDS = 60 * 60;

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

type ReminderSchedule = {
	dueDate: number;
	offsetsDays?: readonly number[];
	uncollectibleAfterDays?: number;
	snapStage?: (at: number) => number;
};

const reminderTimes = (input: ReminderSchedule) => {
	const offsetsDays =
		input.offsetsDays ?? REMINDER_STAGES.map((stage) => stage.offsetDays);
	const stageAt = (index: number): number => {
		const at = input.dueDate + offsetsDays[index]! * SECONDS_PER_DAY;
		return input.snapStage ? input.snapStage(at) : at;
	};
	const lastStage = offsetsDays.length - 1;
	const graceAt = Math.max(
		input.dueDate +
			(input.uncollectibleAfterDays ?? UNCOLLECTIBLE_GRACE_DAYS) *
				SECONDS_PER_DAY,
		lastStage < 0 ? 0 : stageAt(lastStage) + LAST_REMINDER_LEAD_SECONDS,
	);
	const scheduledAt = (index: number): number =>
		index < offsetsDays.length ? stageAt(index) : graceAt;
	return { offsetsDays, graceAt, stageAt, scheduledAt };
};

export const nextReminderCheckAt = (
	input: ReminderSchedule & { attemptCount: number },
): number => reminderTimes(input).scheduledAt(Math.max(0, input.attemptCount));

const stageForOffset = (offsetDays: number): DunningStage => {
	if (offsetDays < 0) {
		return "upcoming";
	}
	return offsetDays === 0 ? "due" : "overdue";
};

// After missed runs it sends only the latest due stage and skips the rest, never a burst.
export const planDunningAction = (
	input: ReminderSchedule & { attemptCount: number; now: number },
): DunningAction => {
	const { attemptCount, now } = input;
	const { offsetsDays, graceAt, stageAt, scheduledAt } = reminderTimes(input);

	if (now >= graceAt) {
		return { kind: "uncollectible" };
	}

	let dueIndex = -1;
	for (let i = 0; i < offsetsDays.length; i++) {
		if (now >= stageAt(i)) {
			dueIndex = i;
		}
	}

	const safeAttemptCount = Math.max(0, attemptCount);

	if (dueIndex < 0 || safeAttemptCount > dueIndex) {
		return { kind: "wait", nextAttemptAt: scheduledAt(safeAttemptCount) };
	}

	const attemptCountAfter = dueIndex + 1;
	return {
		kind: "remind",
		stage: stageForOffset(offsetsDays[dueIndex]!),
		attemptCount: attemptCountAfter,
		nextAttemptAt: scheduledAt(attemptCountAfter),
	};
};
