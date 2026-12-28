import {
	parseC2BCallbackBody,
	parseStkCallbackBody,
} from "@senly/provider/daraja/contracts";
import {
	normalizePhoneNumber,
	normalizeShortCode,
} from "@senly/provider/daraja/protocol";
import fc from "fast-check";
import { describe, it } from "vitest";

const isUncontrolledCrash = (cause: unknown): boolean =>
	cause instanceof TypeError ||
	cause instanceof RangeError ||
	cause instanceof ReferenceError;

const isNumber = (value: number | undefined): boolean =>
	Object.prototype.toString.call(value) === "[object Number]";

const isBoolean = (value: boolean | undefined): boolean =>
	Object.prototype.toString.call(value) === "[object Boolean]";

const isString = (value: string | undefined): boolean =>
	Object.prototype.toString.call(value) === "[object String]";

const adversarialValue = fc.oneof(
	fc.string(),
	fc.integer(),
	fc.constantFrom("", "abc", "1e999", "  42  ", "NaN", "-0", "0x10", "1,000"),
);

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
					return isNumber(result.result_code) && isBoolean(result.success);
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
					return isString(result.transaction_id);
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
					if (result.amount !== undefined && !isNumber(result.amount)) {
						return false;
					}
					return isNumber(result.result_code);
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
						isNumber(result.transaction_amount) &&
						(isNumber(result.transaction_at) ||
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
					return isString(normalizePhoneNumber(phone));
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 1000 },
		);
	});

	it("normalizeShortCode returns a string or throws a controlled validation error", () => {
		fc.assert(
			fc.property(fc.oneof(fc.string(), fc.integer()), (value) => {
				try {
					normalizeShortCode(value);
					return true;
				} catch (error) {
					return !isUncontrolledCrash(error);
				}
			}),
			{ numRuns: 500 },
		);
	});
});
