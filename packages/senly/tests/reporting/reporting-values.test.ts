import { ApiError } from "@senly/errors";
import { uuidv7 } from "uuidv7";
import { describe, expect, it } from "vitest";

import {
	parseReportingValue,
	type ReportingResource,
	type ReportingValue,
	type ReportingValueInput,
	setReportingValue,
} from "@/core/reporting/reporting-values";
import type { DBAdapter } from "@/core/types/db/adapter";

const validInput = (
	overrides: Partial<ReportingValueInput> = {},
): ReportingValueInput => ({
	currency: "KES",
	amount: 100_000,
	rate: "129.50",
	source: "cbk",
	date: "2026-11-25",
	...overrides,
});

const expectValidationError = (fn: () => ReportingValue) => {
	try {
		fn();
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		expect(error.errorCode).toBe("VALIDATION_ERROR");
		expect(error.statusCode).toBe(400);
		return;
	}
	throw new Error("Expected VALIDATION_ERROR");
};

const expectAsyncValidationError = async (
	fn: () => Promise<ReportingValue>,
) => {
	try {
		await fn();
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		expect(error.errorCode).toBe("VALIDATION_ERROR");
		expect(error.statusCode).toBe(400);
		return;
	}
	throw new Error("Expected VALIDATION_ERROR");
};

// SAFETY: invalid resource and id inputs fail validation before any database call.
const unusedCtx = { adapter: {} as DBAdapter };

const parseUntyped = (input: Record<string, string | number | null>) =>
	// SAFETY: tests intentionally pass malformed runtime payloads into parseReportingValue.
	parseReportingValue(input as never);

describe("reporting value validation", () => {
	it("accepts valid ISO 4217 currencies, safe integer minor units, positive decimal-string rates, and ISO 8601 dates", () => {
		expect(parseReportingValue(validInput())).toEqual({
			currency: "KES",
			amount: 100_000,
			rate: "129.50",
			source: "cbk",
			date: "2026-11-25",
		});

		expect(
			parseReportingValue(
				validInput({
					currency: "EUR",
					amount: 0,
					rate: "0.00775",
					source: "  ecb  ",
					date: "2024-02-29",
				}),
			),
		).toEqual({
			currency: "EUR",
			amount: 0,
			rate: "0.00775",
			source: "ecb",
			date: "2024-02-29",
		});

		expect(
			parseReportingValue(
				validInput({
					currency: "UGX",
					amount: Number.MAX_SAFE_INTEGER,
					rate: "130",
					source: "manual",
					date: "2026-11-25T13:30:00+03:00",
				}),
			),
		).toEqual({
			currency: "UGX",
			amount: Number.MAX_SAFE_INTEGER,
			rate: "130",
			source: "manual",
			date: "2026-11-25T13:30:00+03:00",
		});

		expect(
			parseReportingValue(validInput({ date: "2026-11-25T10:30:00Z" })),
		).toMatchObject({ date: "2026-11-25T10:30:00Z" });
	});

	it.each<string | number>([
		"",
		"kes",
		"US",
		"USDA",
		"123",
		"ZZZ",
		"AAA",
		"KES ",
		123,
	])("refuses invalid currency %p", (currency) => {
		expectValidationError(() => parseUntyped({ ...validInput(), currency }));
	});

	it.each<number | string | null>([
		12.5,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		Number.NEGATIVE_INFINITY,
		Number.MAX_SAFE_INTEGER + 1,
		Number.MIN_SAFE_INTEGER - 1,
		"1000",
		null,
	])("refuses non-safe-integer amount %p", (amount) => {
		expectValidationError(() => parseUntyped({ ...validInput(), amount }));
	});

	it.each<string | number>([
		129.5,
		"",
		"   ",
		"0",
		"0.0",
		"0.00",
		"-129.5",
		"+129.5",
		"01.5",
		"129.",
		".5",
		"1e2",
		"1.5e-3",
		"129.5.0",
		" 129.5 ",
		"NaN",
		"Infinity",
		"abc",
		"1".repeat(65),
	])("refuses invalid decimal-string rate %p", (rate) => {
		expectValidationError(() => parseUntyped({ ...validInput(), rate }));
	});

	it.each<string | number>(["", "   ", "\t\n", "a".repeat(256), 42])(
		"refuses invalid source %p",
		(source) => {
			expectValidationError(() => parseUntyped({ ...validInput(), source }));
		},
	);

	it.each<string | number>([
		"",
		"not-a-date",
		"25/11/2026",
		"2026-1-5",
		"2026-02-29",
		"2026-04-31",
		"2026-13-01",
		"2026-11-25T25:00:00Z",
		"2026-11-25T10:30:00",
		1_732_500_000,
	])("refuses invalid ISO 8601 date %p", (date) => {
		expectValidationError(() => parseUntyped({ ...validInput(), date }));
	});

	it("refuses unknown resources and malformed or mismatched object ids", async () => {
		const id = uuidv7();
		await expectAsyncValidationError(() =>
			setReportingValue(
				unusedCtx,
				// SAFETY: test intentionally passes an unsupported resource name.
				"customer" as ReportingResource,
				`cus_${id}`,
				validInput(),
			),
		);
		await expectAsyncValidationError(() =>
			setReportingValue(unusedCtx, "invoice", "", validInput()),
		);
		await expectAsyncValidationError(() =>
			setReportingValue(unusedCtx, "invoice", "not-a-uuid", validInput()),
		);
		await expectAsyncValidationError(() =>
			setReportingValue(unusedCtx, "invoice", `cn_${id}`, validInput()),
		);
		await expectAsyncValidationError(() =>
			setReportingValue(unusedCtx, "payout", `in_${id}`, validInput()),
		);
	});
});

it("uses the pinned currency table for merchant reporting values", () => {
	expect(parseReportingValue(validInput({ currency: "XAD" })).currency).toBe(
		"XAD",
	);
	expectValidationError(() =>
		parseReportingValue(validInput({ currency: "CNH" })),
	);
});
