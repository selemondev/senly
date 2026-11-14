import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";
import { describe, expect, test } from "vitest";

import { CREDITABLE_OPEN_INVOICE_STATUSES } from "@/core/credit-notes/credit-notes";
import { FINALIZED_SETTLEABLE_INVOICE_STATUSES } from "@/core/db/adapters/internal/adapter-statuses";
import { BULK_VOIDABLE_INVOICE_STATUSES } from "@/core/invoices/void-invoice";

const expectNarrowerGuard = (
	narrow: readonly string[],
	sources: readonly string[],
) => {
	expect(narrow.length).toBeGreaterThan(0);
	for (const status of narrow) expect(sources).toContain(status);
};

describe("invoice status guards narrower than their lifecycle event", () => {
	test.each([
		[
			"credit note amount changes",
			CREDITABLE_OPEN_INVOICE_STATUSES,
			invoiceLifecycle.sources({ type: "PAY" }),
		],
		[
			"settling a zero-amount invoice at finalize",
			FINALIZED_SETTLEABLE_INVOICE_STATUSES,
			invoiceLifecycle.sources({ type: "PAY" }),
		],
		[
			"subscription and test clock invoice voids",
			BULK_VOIDABLE_INVOICE_STATUSES,
			invoiceLifecycle.sources({ type: "VOID" }),
		],
	])("%s stay within the lifecycle sources", (_, narrow, sources) => {
		expectNarrowerGuard(narrow, sources);
	});
});
