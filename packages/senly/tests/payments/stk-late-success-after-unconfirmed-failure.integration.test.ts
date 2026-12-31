import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"unacknowledged prompts",
	() => {
		const merchant = callbackFixture();
		test.each([5, 60, 1440])(
			"a late callback %i minutes after a timed-out prompt cannot supply its own acknowledgment",
			async (minutes) => {
				const h = merchant();
				const phone = "+254712345678";
				const id = await h.createIntent(phone);
				await h.confirm(id);
				h.pushPlans.push({ kind: "hang_up" });
				await h.runInitiations();
				const [attempt] = await h.attemptsOf(id);
				const sent = new Date(Date.now() - minutes * 60000);
				await h.db.update(
					"payment_attempts",
					{ created_at: sent, sent_at: sent },
					{ id: stripPrefix(attempt!.id) },
				);
				await handleAttemptCheck(
					{ attempt_id: attempt!.id, network: "mpesa" },
					h.deps,
				);
				const body = stkCallbackBody(
					"ws_CO_LATE_" + minutes,
					0,
					phone,
					"TKUNKNOWN1",
				);
				await h.deliverStkCallback(body);
				await h.deliverStkCallback(body);
				expect(await h.attemptsOf(id)).toMatchObject([
					{
						status: "OUTCOME_UNKNOWN",
						provider_reference: null,
						receipt_id: null,
						reconciliation_required_at: expect.any(Date),
					},
				]);
				expect(h.queried).toEqual([]);
				expect(h.sends).toHaveLength(1);
				await expectNoCapture(h, id);
			},
		);
	},
);
