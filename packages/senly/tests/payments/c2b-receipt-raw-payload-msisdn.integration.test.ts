import { CollectionMethod } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"personal data kept in a settled paybill receipt (real PostgreSQL + Redis)",
	() => {
		const SUBSCRIBER = "712345678";
		const fixture = usePaybill();
		test("a settled paybill receipt keeps no full payer MSISDN inside raw", async () => {
			const customer = await fixture().kit.internalAdapter.createCustomer({
				email: `c2b-pii-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+254${SUBSCRIBER}`,
			});
			const invoice = await fixture().kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await fixture().kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = 10000, total = 10000, amount_due = 10000,
				       number = 'PII-000001', created_at = $2, finalized_at = $2, updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id), fixture().time],
			);
			await fixture().settle(
				paybill("QKPII00001", "PII-000001", "100", "254" + SUBSCRIBER),
			);

			const { rows } = await fixture().kit.pool.query<{
				matched: boolean;
				raw: unknown;
			}>(
				"select matched_invoice_id is not null as matched, raw from payment_receipts where provider_transaction_id = 'QKPII00001'",
			);
			expect(rows.map((row) => row.matched)).toEqual([true]);
			const stored = JSON.stringify(rows[0]!.raw);
			expect(
				stored.match(new RegExp(`[^"]*${SUBSCRIBER}[^"]*`, "g")) ?? [],
			).toEqual([]);
		}, 60_000);
	},
);
