import { describe, expect, it } from "vitest";

import {
	readCheckoutEntitledBenefits,
	withCheckoutEntitledBenefits,
} from "@/core/checkout/entitled-benefits";

describe("checkout entitled benefits record", () => {
	it("reads back the ids it was given, once each, beside other metadata", () => {
		const metadata = withCheckoutEntitledBenefits({ note: "kept" }, [
			"ben_1",
			"ben_2",
			"ben_1",
		]);

		expect(metadata).toMatchObject({ note: "kept" });
		expect(readCheckoutEntitledBenefits(metadata)).toEqual(["ben_1", "ben_2"]);
	});

	it("reads an empty record as no benefits", () => {
		expect(
			readCheckoutEntitledBenefits(withCheckoutEntitledBenefits({}, [])),
		).toEqual([]);
	});

	it("reads a session with no record, or a damaged one, as no benefits", () => {
		expect(readCheckoutEntitledBenefits(null)).toEqual([]);
		expect(readCheckoutEntitledBenefits({})).toEqual([]);
		expect(
			readCheckoutEntitledBenefits({ _senly_entitled_benefit_ids: "ben_1" }),
		).toEqual([]);
	});
});
