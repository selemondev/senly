/**
 * Phase 2.6 / finding F9 — fuzz the Daraja callback + amount parsers.
 *
 * The callback receivers accept attacker-influenced JSON (M-Pesa does not sign callbacks).
 * Robustness property: on ANY input a parser/normalizer either returns a well-formed value
 * or fails in a CONTROLLED way (a Zod validation error, or a deliberate provider validation
 * error) — never an UNCONTROLLED crash (a TypeError / RangeError / ReferenceError from,
 * e.g., reading a property off undefined or `Number()` blowing up). Structurally-valid but
 * adversarial values (non-numeric amounts, junk timestamps, huge strings) must not crash
 * the post-parse `Number()` / `String()` / date code either.
 */

import fc from "fast-check";
import { describe, it } from "vitest";

import {
	parseC2BCallbackBody,
	parseStkCallbackBody,
} from "@/core/providers/daraja/contracts";
import {
	normalizePhoneNumber,
	normalizeShortCode,
} from "@/core/providers/daraja/utils";

// A thrown validation error (ZodError, provider ApiError, plain Error) is acceptable —
// only a runtime crash from unhandled bad input is a defect.
const isUncontrolledCrash = (error: unknown): boolean =>
	error instanceof TypeError ||
	error instanceof RangeError ||
	error instanceof ReferenceError;

// Schema-valid STK CallbackMetadata Value is `string | number`; make it hostile.
const adversarialValue = fc.oneof(
	fc.string(),
	fc.integer(),
	fc.constantFrom("", "abc", "1e999", "  42  ", "NaN", "-0", "0x10", "1,000"),
);

// Every C2B field is a (trimmed) string in the schema.
const adversarialString = fc.oneof(
	fc.string(),
	fc.constantFrom(
		"",
		"abc",
		"1e999",
		"20260705120000",
		"not-a-date",
		"9999",
		"254700000000",
		"***",
	),
);

const stkCallbackItem = fc.record({
	Name: fc.oneof(
		fc.constantFrom(
			"Amount",
			"MpesaReceiptNumber",
			"TransactionDate",
			"PhoneNumber",
		),
		fc.string(),
	),
	Value: adversarialValue,
});

const validStkBody = fc.record({
	Body: fc.record({
		stkCallback: fc.record({
			MerchantRequestID: fc.string(),
			CheckoutRequestID: fc.string(),
			ResultCode: fc.integer(),
			ResultDesc: fc.string(),
			CallbackMetadata: fc.option(
				fc.record({ Item: fc.array(stkCallbackItem, { maxLength: 12 }) }),
				{ nil: undefined },
			),
		}),
	}),
});

const validC2BBody = fc.record({
	TransactionType: adversarialString,
	TransID: adversarialString,
	TransTime: adversarialString,
	TransAmount: adversarialString,
	BusinessShortCode: adversarialString,
	BillRefNumber: adversarialString,
	InvoiceNumber: adversarialString,
	OrgAccountBalance: adversarialString,
	ThirdPartyTransID: adversarialString,
	MSISDN: adversarialString,
	FirstName: adversarialString,
	MiddleName: adversarialString,
	LastName: adversarialString,
});

describe("F9 fuzz — callback parsers never crash on arbitrary input", () => {
	it("parseStkCallbackBody: returns a result or fails controlled, never crashes", () => {
		fc.assert(
			fc.property(fc.anything(), (body) => {
				try {
					const result = parseStkCallbackBody(body);
					return (
						typeof result.result_code === "number" &&
						typeof result.success === "boolean"
					);
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 1000 },
		);
	});

	it("parseC2BCallbackBody: returns a result or fails controlled, never crashes", () => {
		fc.assert(
			fc.property(fc.anything(), (body) => {
				try {
					const result = parseC2BCallbackBody(body);
					return typeof result.transaction_id === "string";
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 1000 },
		);
	});
});

describe("F9 fuzz — structurally-valid adversarial values do not crash the post-parse code", () => {
	it("parseStkCallbackBody handles hostile CallbackMetadata values", () => {
		fc.assert(
			fc.property(validStkBody, (body) => {
				try {
					const result = parseStkCallbackBody(body);
					// amount, when present, is numeric (possibly NaN — downstream integer/amount
					// guards reject that; the parser must not crash).
					if (
						result.amount !== undefined &&
						typeof result.amount !== "number"
					) {
						return false;
					}
					return typeof result.result_code === "number";
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 800 },
		);
	});

	it("parseC2BCallbackBody handles hostile amount and timestamp values", () => {
		fc.assert(
			fc.property(validC2BBody, (body) => {
				try {
					const result = parseC2BCallbackBody(body);
					return (
						typeof result.transaction_amount === "number" &&
						(typeof result.transaction_at === "number" ||
							result.transaction_at === undefined)
					);
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 800 },
		);
	});
});

describe("F9 fuzz — amount/phone normalizers fail controlled, never crash", () => {
	it("normalizePhoneNumber returns a string or throws a controlled validation error", () => {
		fc.assert(
			fc.property(fc.string(), (phone) => {
				try {
					return typeof normalizePhoneNumber(phone) === "string";
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 1000 },
		);
	});

	it("normalizeShortCode returns a string or throws a controlled validation error", () => {
		fc.assert(
			fc.property(
				fc.oneof(fc.string(), fc.integer(), fc.constant(undefined)),
				(value) => {
					try {
						return typeof normalizeShortCode(value) === "string";
					} catch (error) {
						return !isUncontrolledCrash(error);
					}
				},
			),
			{ numRuns: 500 },
		);
	});
});
