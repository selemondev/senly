import { describe, expect, test } from "vitest";

import { reversibleExcess } from "@/core/invoices/settle-invoice";
import { DARAJA_PROFILE } from "@/core/payments/provider-profile";
import type { ProviderProfile } from "@/core/payments/provider-profile";

const wholeUnitProfile: ProviderProfile = {
	...DARAJA_PROFILE,
	clearingAccount: "FAKEPAY_CLEARING",
	amounts: { ...DARAJA_PROFILE.amounts, unit: 1 },
};

describe("reversibleExcess", () => {
	test("keeps whole shillings for Daraja", () => {
		expect(reversibleExcess(150_050, 50_040, DARAJA_PROFILE)).toBe(50_000);
		expect(reversibleExcess(150_000, 50_000, DARAJA_PROFILE)).toBe(50_000);
	});

	test("returns the whole unapplied amount for a provider that settles single minor units", () => {
		expect(reversibleExcess(150_050, 50_040, wholeUnitProfile)).toBe(50_040);
	});
});
