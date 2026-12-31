import { CURRENCY_EXPONENTS_2026_12_27 } from "@senly/shared";
import * as z from "zod";

import { reportingValueSchema as previous } from "../../2026-11-26/api/reporting.schema";

export const reportingValueSchema = previous.extend({
	currency: z
		.string()
		.refine((value) => Object.hasOwn(CURRENCY_EXPONENTS_2026_12_27, value), {
			message: "must be a valid ISO 4217 currency code",
		})
		.describe("ISO 4217 currency code for the reporting value."),
});
