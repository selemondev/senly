import { formatMoney, money } from "@senly/shared";
import { expect, test } from "vitest";

import { money as layoutMoney } from "@/core/documents/document-layout";

test.each([
	0, 1, 8_000, 58_000, 100_000, 150_000, -8_000, 2_500_000_000, 123_456_789,
])(
	"formatMoney prints KES %i minor units the way the document layout does",
	(amount) => {
		expect(formatMoney(money(amount, "KES"))).toBe(layoutMoney(amount));
	},
);
