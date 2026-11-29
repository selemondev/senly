import * as z from "zod";

const ISO_4217_CODE_RE = /^[A-Z]{3}$/;
const ISO_4217_CODES: ReadonlySet<string> = new Set(
	Intl.supportedValuesOf("currency"),
);
const DECIMAL_RATE_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const NON_ZERO_DIGIT_RE = /[1-9]/;

export const reportingValueSchema = z.object({
	currency: z
		.string()
		.refine(
			(value) => ISO_4217_CODE_RE.test(value) && ISO_4217_CODES.has(value),
			{ message: "must be a valid ISO 4217 currency code" },
		)
		.describe("ISO 4217 currency code for the reporting value."),
	amount: z
		.number()
		.int()
		.refine(Number.isSafeInteger, { message: "must be a safe integer" })
		.describe("Reporting amount in minor units of the reporting currency."),
	rate: z
		.string()
		.max(64, "must be at most 64 characters")
		.refine(
			(value) => DECIMAL_RATE_RE.test(value) && NON_ZERO_DIGIT_RE.test(value),
			{ message: "must be a positive decimal string" },
		)
		.describe("Positive decimal exchange rate string recorded by the caller."),
	source: z
		.string()
		.trim()
		.min(1, "must be a non-empty string")
		.max(255, "must be at most 255 characters")
		.refine((value) => !value.includes("\0"), {
			message: "must not contain null bytes",
		})
		.describe("Origin of the rate or reporting value."),
	date: z
		.union([z.iso.date(), z.iso.datetime({ offset: true })])
		.refine((value) => value.length <= 64, {
			message: "must be at most 64 characters",
		})
		.describe("ISO 8601 date or timestamp for the reporting value."),
});

export const reportingDeleteResponseSchema = z.object({
	deleted: z.boolean(),
});

export type ReportingValueRequest = z.infer<typeof reportingValueSchema>;
export type ReportingValueResponse = z.infer<typeof reportingValueSchema>;
export type ReportingDeleteResponse = z.infer<
	typeof reportingDeleteResponseSchema
>;
