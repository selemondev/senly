import { afterEach, beforeEach } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	handleAttemptCheck,
	handleAttemptSweep,
} from "@/core/queue/workers/neutral-payment-jobs";

import {
	startStkHarness,
	type StkHarness,
} from "./attempt-dual-write/stk-harness";

export function sweepPrompts() {
	let h: StkHarness;
	let phone = 711111111;
	beforeEach(async () => {
		h = await startStkHarness("postgres:16");
	}, 120_000);
	afterEach(async () => {
		await h?.teardown();
	}, 60_000);

	async function sent(reference: string, minutesAgo = 20) {
		const id = await h.createIntent("+254" + phone++);
		await h.confirm(id);
		h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
		await h.runInitiations();
		const [attempt] = await h.attemptsOf(id);
		if (!attempt || attempt.status !== "PENDING")
			throw new Error("Missing accepted prompt");
		await h.db.update(
			"payment_attempts",
			{ next_check_at: new Date(Date.now() - minutesAgo * 60000) },
			{ id: stripPrefix(attempt.id) },
		);
		h.queryResults.set(reference, "4999");
		return { id, attemptId: attempt.id };
	}

	async function poll(limit = 100) {
		const result = await handleAttemptSweep(h.db.internal, h.queues, limit);
		const jobs = await h.queues.payment.getJobs(["waiting", "prioritized"]);
		const checks = jobs.flatMap((job) =>
			job?.data.type === "attempt_check" ? [job.data.data] : [],
		);
		const outcomes = await Promise.allSettled(
			checks.map((data) => handleAttemptCheck(data, h.deps)),
		);
		await Promise.all(jobs.map((job) => job.remove()));
		return {
			...result,
			errors: outcomes.filter((outcome) => outcome.status === "rejected")
				.length,
		};
	}
	return { merchant: () => h, sent, poll };
}
