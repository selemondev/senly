import { ProviderRequestStatus } from "@senly/machines";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { preparePayout } from "@/core/payouts/provider";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import {
	createPayoutHarness,
	API_VERSION,
	type PayoutHarness,
	PAYOUT_PHONE,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"currency-specific payout bindings",
	() => {
		let h: PayoutHarness;
		beforeAll(async () => {
			h = await createPayoutHarness();
		}, 120000);
		afterAll(async () => {
			await h?.teardown();
		});
		it("rejects an unsupported currency before creating a binding", async () => {
			await expect(
				preparePayout(
					h.context,
					50000,
					"USD",
					PAYOUT_PHONE,
					"customer",
					true,
					false,
				),
			).rejects.toMatchObject({ errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED" });
		});
		it("never sends when stored money differs from the authorized payment", async () => {
			const p = await h.seedPayout({
				sendStatus: ProviderRequestStatus.NOT_SENT,
			});
			await h.kit.pool.query("update payouts set currency='USD' where id=$1", [
				stripPrefix(p.id),
			]);
			await expect(
				handlePayoutSend(
					{ payout_id: p.id },
					{
						context: h.context,
						adapter: h.kit.adapter,
						internalAdapter: h.kit.internalAdapter,
						apiVersion: API_VERSION,
					},
				),
			).rejects.toThrow();
			expect(h.send).not.toHaveBeenCalled();
			expect(await h.ledgerRows(p.id)).toEqual([]);
		});
	},
);
