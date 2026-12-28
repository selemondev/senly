import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Paybill account numbers typed in another case (real PostgreSQL)",
	() => {
		const fixture = usePaybill();
		test.each(["inv-000101", " Inv-000101 "])(
			"a payment to invoice INV-000101 typed as %j is accepted",
			async (typed) => {
				await fixture().invoice("INV-000101", 5_000);

				const body = paybill("QKLOWER001", typed, "50.00");
				const result = await fixture().post(body, "c2bValidation");

				expect(String(result.ResultCode)).toBe("0");
				expect(await fixture().settle(body)).toMatchObject({
					status: "SETTLED",
				});
				expect(
					(
						await fixture().kit.internalAdapter.findInvoiceByNumber(
							"INV-000101",
						)
					)?.status,
				).toBe("PAID");
			},
		);
	},
);
