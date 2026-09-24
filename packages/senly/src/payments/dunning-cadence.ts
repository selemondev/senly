/**
 * Dunning cadence for SEND_INVOICE arrears invoices: a few reminders relative to
 * the due date, then UNCOLLECTIBLE at a fixed grace deadline. Posts nothing to the
 * ledger (cash basis) and stays DB-free so stage selection is unit-testable.
 */

const SECONDS_PER_DAY = 86_400;

/**
 * Reminder offsets in days relative to `due_date`. The array index is the attempt
 * number persisted to `invoices.attempt_count`.
 */
export const REMINDER_STAGES = [
	{ offsetDays: -3, stage: "upcoming" },
	{ offsetDays: 0, stage: "due" },
	{ offsetDays: 3, stage: "overdue" },
] as const;

export type DunningStage = (typeof REMINDER_STAGES)[number]["stage"];

/**
 * Days after `due_date` at which an unpaid invoice is given up on and marked
 * UNCOLLECTIBLE. Must sit at/after the last reminder offset so every stage gets
 * a chance to fire before the invoice is abandoned.
 */
export const UNCOLLECTIBLE_GRACE_DAYS = 7;

/**
 * How far BEFORE `due_date` the sweep must look to catch invoices entering their
 * earliest ("upcoming") reminder window. Derived from the first stage offset so
 * the scan window and the cadence can never drift apart.
 */
export const DUNNING_SCAN_LEAD_DAYS = Math.max(
	0,
	-REMINDER_STAGES[0].offsetDays,
);

export type DunningAction =
	| { kind: "uncollectible" }
	| {
			kind: "remind";
			stage: DunningStage;
			/**
			 * Reminder count after this send — equal to the index of the next unsent
			 * stage. Persisted to `invoices.attempt_count` so a re-run knows this
			 * stage is already done (idempotency).
			 */
			attemptCount: number;
			/**
			 * Unix SECONDS of the next unsent reminder, or the grace deadline once all
			 * reminders are exhausted. Persisted to `invoices.next_payment_attempt`
			 * for observability (the scan itself keys off `due_date`, not this).
			 */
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

/**
 * Decide what the sweep should do for one OPEN SEND_INVOICE invoice, given its
 * due date, the number of reminders already sent (`attemptCount`), and the
 * current time — all in unix SECONDS.
 *
 * Idempotency: a stage is (re-)sent only when its scheduled time has passed AND
 * its index is >= `attemptCount`. On catch-up after one or more missed runs we
 * emit just the single most-recent due stage (never a burst of back-to-back
 * emails) and advance `attemptCount` past every stage that should have fired.
 */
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

	// Highest reminder stage whose scheduled time has already arrived.
	let dueIndex = -1;
	for (let i = 0; i < REMINDER_STAGES.length; i++) {
		if (now >= dueDate + REMINDER_STAGES[i]!.offsetDays * SECONDS_PER_DAY) {
			dueIndex = i;
		}
	}

	const safeAttemptCount = Math.max(0, attemptCount);

	// No stage due yet, or everything due so far is already sent: just wait for
	// the next scheduled moment.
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
