import { createProviderRegistry } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { describe, expect, test, vi } from "vitest";

import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"Daraja refund credentials with PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		function initiator(name: string, credential: string, password: string) {
			vi.stubEnv("DARAJA_INITIATOR_NAME", name);
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", credential);
			vi.stubEnv("DARAJA_INITIATOR_PASSWORD", password);
		}
		test.each([
			["a name and no credential", "testapi", "", ""],
			["a credential and no name", "", "credential", ""],
			["a password and no name", "", "", "password"],
		])(
			"refuses %s before the first payment",
			async (_label, name, credential, password) => {
				initiator(name, credential, password);
				await expect(
					createProviderRegistry({
						providers: { mobile: daraja() },
						mode: "test",
						baseURL: "https://merchant.example/billing",
					}),
				).rejects.toThrow(/initiator|provider/i);
			},
		);

		test("collect-only merchants cannot reserve money or queue a refund", async () => {
			initiator("", "", "");
			const { database, ctx, create, calls } = await pay(1000);
			const snapshot = async () => ({
				refunds: (await database.pool.query("select id from refunds")).rowCount,
				ledger: (await database.pool.query("select id from ledger_entries"))
					.rowCount,
				jobs: (
					await ctx.internalQueues!.payment.getJobs([
						"waiting",
						"active",
						"delayed",
						"prioritized",
					])
				).filter((j) => j?.data.type === "refund_send"),
			});
			const before = await snapshot();
			expect(before.refunds).toBe(0);
			expect(before.jobs).toEqual([]);
			await expect(create(1000)).rejects.toMatchObject({
				errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED",
				statusCode: 409,
			});
			expect(await snapshot()).toEqual(before);
			expect(calls).toEqual([]);
		}, 60000);

		test.each([
			["a name and a credential", "testapi", "credential", ""],
			["a name and a password", "testapi", "", "password"],
		])(
			"creates exactly one pending refund with %s",
			async (_label, name, credential, password) => {
				initiator(name, credential, password);
				const { database, create, calls } = await pay(1000);
				const refund = await create(1000);
				expect(refund).toMatchObject({
					currency: "KES",
					amount: 1000,
					status: "PENDING",
				});
				expect(
					(await database.pool.query("select id from refunds")).rowCount,
				).toBe(1);
				expect(calls).toEqual([]);
			},
			60000,
		);
	},
);
