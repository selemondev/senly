import { describe, expect, test } from "vitest";

import {
	DUNNING_SCAN_LEAD_DAYS,
	planDunningAction,
	REMINDER_STAGES,
	UNCOLLECTIBLE_GRACE_DAYS,
} from "@/core/payments/dunning-cadence";

const DAY = 86_400;
// Fixed due date (unix seconds) so every case reasons about offsets from it.
const DUE = 1_700_000_000;

describe("planDunningAction", () => {
	test("waits with nothing sent before the first reminder window opens", () => {
		// 4 days before due — earlier than the -3d upcoming stage.
		const action = planDunningAction({
			dueDate: DUE,
			attemptCount: 0,
			now: DUE - 4 * DAY,
		});
		expect(action.kind).toBe("wait");
		if (action.kind === "wait") {
			// Next scheduled moment is the upcoming stage at due - 3d.
			expect(action.nextAttemptAt).toBe(DUE - 3 * DAY);
		}
	});

	test("sends 'upcoming' at due - 3d when none sent yet", () => {
		const action = planDunningAction({
			dueDate: DUE,
			attemptCount: 0,
			now: DUE - 3 * DAY,
		});
		expect(action.kind).toBe("remind");
		if (action.kind === "remind") {
			expect(action.stage).toBe("upcoming");
			expect(action.attemptCount).toBe(1);
			expect(action.nextAttemptAt).toBe(DUE); // next stage: due day
		}
	});

	test("sends 'due' on the due day when upcoming already sent", () => {
		const action = planDunningAction({
			dueDate: DUE,
			attemptCount: 1,
			now: DUE,
		});
		expect(action.kind).toBe("remind");
		if (action.kind === "remind") {
			expect(action.stage).toBe("due");
			expect(action.attemptCount).toBe(2);
			expect(action.nextAttemptAt).toBe(DUE + 3 * DAY);
		}
	});

	test("sends 'overdue' at due + 3d when first two sent", () => {
		const action = planDunningAction({
			dueDate: DUE,
			attemptCount: 2,
			now: DUE + 3 * DAY,
		});
		expect(action.kind).toBe("remind");
		if (action.kind === "remind") {
			expect(action.stage).toBe("overdue");
			expect(action.attemptCount).toBe(3);
			// No further reminders: next scheduled moment is the grace deadline.
			expect(action.nextAttemptAt).toBe(DUE + UNCOLLECTIBLE_GRACE_DAYS * DAY);
		}
	});

	test("does not re-send a stage already recorded in attempt_count", () => {
		// Upcoming stage time has passed but attempt_count already counts it.
		const action = planDunningAction({
			dueDate: DUE,
			attemptCount: 1,
			now: DUE - 3 * DAY + 60,
		});
		expect(action.kind).toBe("wait");
	});

	test("on catch-up sends only the latest due stage, advancing past skipped ones", () => {
		// Sweep missed the upcoming + due windows; now at overdue with none sent.
		const action = planDunningAction({
			dueDate: DUE,
			attemptCount: 0,
			now: DUE + 3 * DAY,
		});
		expect(action.kind).toBe("remind");
		if (action.kind === "remind") {
			// Jumps straight to the current stage — no burst of the earlier two.
			expect(action.stage).toBe("overdue");
			expect(action.attemptCount).toBe(REMINDER_STAGES.length);
		}
	});

	test("marks uncollectible at the grace deadline regardless of attempt_count", () => {
		expect(
			planDunningAction({
				dueDate: DUE,
				attemptCount: 3,
				now: DUE + UNCOLLECTIBLE_GRACE_DAYS * DAY,
			}).kind,
		).toBe("uncollectible");
	});

	test("grace transition fires even when reminders were never sent", () => {
		expect(
			planDunningAction({
				dueDate: DUE,
				attemptCount: 0,
				now: DUE + UNCOLLECTIBLE_GRACE_DAYS * DAY + DAY,
			}).kind,
		).toBe("uncollectible");
	});

	test("scan lead covers the earliest reminder offset", () => {
		const earliestOffset = Math.min(
			...REMINDER_STAGES.map((s) => s.offsetDays),
		);
		expect(DUNNING_SCAN_LEAD_DAYS).toBe(Math.max(0, -earliestOffset));
	});
});
