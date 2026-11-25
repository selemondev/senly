import { CollectionMethod } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { processC2BValidation } from "@/core/providers/daraja/process";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"Paybill account numbers typed in another case (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
			stubDarajaCollectEnv();
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedOpenInvoice = async (number: string, total: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `typed-case-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254700000001",
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(), number = $3
				 where id = $2`,
				[total, stripPrefix(invoice.id), number],
			);
		};

		const validate = (billRef: string) =>
			// SAFETY: processC2BValidation reads only internalAdapter, options.redis and secret.
			processC2BValidation(
				{
					internalAdapter: kit.internalAdapter,
					options: {
						redis: { setIfAbsent: async () => true, get: async () => null },
					},
					secret: "x".repeat(64),
				} as never,
				{
					TransactionType: "Pay Bill",
					TransID: "QKLOWER001",
					TransTime: "20261114212149",
					TransAmount: "50.00",
					BusinessShortCode: "600000",
					BillRefNumber: billRef,
					InvoiceNumber: "",
					OrgAccountBalance: "",
					ThirdPartyTransID: "",
					MSISDN: "254700000001",
					FirstName: "Wanjiru",
					MiddleName: "",
					LastName: "",
				},
			);

		test.each(["inv-000101", " Inv-000101 "])(
			"a payment to invoice INV-000101 typed as %j is accepted",
			async (typed) => {
				await seedOpenInvoice("INV-000101", 5_000);

				const result = await validate(typed);

				expect(String(result.validation_response.ResultCode)).toBe("0");
			},
		);
	},
);
