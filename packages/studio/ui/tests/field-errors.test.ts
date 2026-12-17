import { describe, expect, it } from "vitest";

import { markErrors, recheckErrors } from "../src/components/field-errors";

type LineErrors = { price?: string; quantity?: string };
type Errors = { customer?: string; lines?: LineErrors[] };

const PRICE = "Choose a price";
const QUANTITY = "Enter a whole quantity";

describe("recheckErrors", () => {
	it("re-checks the rows that showed an error and keeps a row added later silent", () => {
		const shown = markErrors<Errors>(
			{ marked: {}, shown: {} },
			{ lines: [{ price: PRICE }] },
		);
		const fresh: Errors = {
			customer: "Choose a customer",
			lines: [{ quantity: QUANTITY }, { price: PRICE }],
		};
		expect(recheckErrors(shown, {}, () => fresh).shown).toEqual({
			lines: [{}],
		});
	});

	it("moves the checked rows with a row the reader removes", () => {
		const shown = markErrors<Errors>(
			{ marked: {}, shown: {} },
			{ lines: [{ price: PRICE }, { quantity: QUANTITY }] },
		);
		const removed = markErrors(shown, (current) => ({
			...current,
			lines: current.lines?.filter((_, at) => at !== 0),
		}));
		expect(
			recheckErrors(removed, {}, () => ({ lines: [{ quantity: QUANTITY }] }))
				.shown,
		).toEqual({ lines: [{ quantity: QUANTITY }] });
	});
});
