import { describe, expect, it } from "vitest";

import {
	createPrepaidMoneyFormat,
	defaultPrepaidCreditsLabels,
	initialPrepaidAmountChoice,
	initialPrepaidCustomAmount,
	parsePrepaidAmount,
	PREPAID_CUSTOM_AMOUNT,
	prepaidApproveText,
	prepaidBalanceTone,
	prepaidDaysLeft,
	prepaidDaysLeftText,
	prepaidLowBalanceThreshold,
	prepaidSelectedAmount,
	validatePrepaidAmount,
} from "../src/prepaid-credits";

const labels = defaultPrepaidCreditsLabels;
const money = (value: number) => `KES ${value}`;

describe("parsePrepaidAmount", () => {
	it("strips spaces and thousands commas", () => {
		expect(parsePrepaidAmount("1,500")).toBe(1500);
		expect(parsePrepaidAmount(" 2 500 ")).toBe(2500);
	});

	it("accepts up to two decimals", () => {
		expect(parsePrepaidAmount("12.5")).toBe(12.5);
		expect(parsePrepaidAmount("12.50")).toBe(12.5);
		expect(parsePrepaidAmount("12.505")).toBeNull();
	});

	it("rejects empty, signed and non-digit input", () => {
		expect(parsePrepaidAmount("")).toBeNull();
		expect(parsePrepaidAmount("-5")).toBeNull();
		expect(parsePrepaidAmount("12.")).toBeNull();
		expect(parsePrepaidAmount(".5")).toBeNull();
		expect(parsePrepaidAmount("1e3")).toBeNull();
		expect(parsePrepaidAmount("abc")).toBeNull();
	});
});

describe("initialPrepaidAmountChoice", () => {
	it("starts on the second preset without a default amount", () => {
		expect(initialPrepaidAmountChoice([500, 1000, 2500], undefined)).toBe(
			"1000",
		);
	});

	it("falls back to the only preset, then to the custom field", () => {
		expect(initialPrepaidAmountChoice([500], undefined)).toBe("500");
		expect(initialPrepaidAmountChoice([], undefined)).toBe(
			PREPAID_CUSTOM_AMOUNT,
		);
	});

	it("selects a preset default and sends any other default to the custom field", () => {
		expect(initialPrepaidAmountChoice([500, 1000], 500)).toBe("500");
		expect(initialPrepaidAmountChoice([500, 1000], 750)).toBe(
			PREPAID_CUSTOM_AMOUNT,
		);
	});
});

describe("initialPrepaidCustomAmount", () => {
	it("fills the custom field only for a non-preset default", () => {
		expect(initialPrepaidCustomAmount([500, 1000], 750)).toBe("750");
		expect(initialPrepaidCustomAmount([500, 1000], 500)).toBe("");
		expect(initialPrepaidCustomAmount([500, 1000], undefined)).toBe("");
	});

	it("keeps a zero default", () => {
		expect(initialPrepaidCustomAmount([500], 0)).toBe("0");
	});
});

describe("prepaidSelectedAmount", () => {
	it("reads the preset value or parses the custom field", () => {
		expect(prepaidSelectedAmount("1000", "")).toBe(1000);
		expect(prepaidSelectedAmount(PREPAID_CUSTOM_AMOUNT, "1,250")).toBe(1250);
		expect(prepaidSelectedAmount(PREPAID_CUSTOM_AMOUNT, "")).toBeNull();
	});
});

describe("validatePrepaidAmount", () => {
	const preset = { choice: "500", customValue: "" };
	const custom = (customValue: string) => ({
		choice: PREPAID_CUSTOM_AMOUNT,
		customValue,
	});

	it("asks for an amount when the custom field is blank", () => {
		expect(validatePrepaidAmount(null, custom("  "), labels, money)).toBe(
			labels.amountRequired,
		);
	});

	it("flags unparseable custom input", () => {
		expect(validatePrepaidAmount(null, custom("12a"), labels, money)).toBe(
			labels.amountInvalid,
		);
	});

	it("treats zero as missing", () => {
		expect(validatePrepaidAmount(0, custom("0"), labels, money)).toBe(
			labels.amountRequired,
		);
	});

	it("enforces inclusive min and max with formatted values", () => {
		const limits = { ...preset, minAmount: 100, maxAmount: 1000 };
		expect(validatePrepaidAmount(99, limits, labels, money)).toBe(
			"Enter at least KES 100.",
		);
		expect(validatePrepaidAmount(1001, limits, labels, money)).toBe(
			"Enter KES 1000 or less.",
		);
		expect(validatePrepaidAmount(100, limits, labels, money)).toBeNull();
		expect(validatePrepaidAmount(1000, limits, labels, money)).toBeNull();
	});

	it("accepts any positive amount without limits", () => {
		expect(validatePrepaidAmount(0.01, preset, labels, money)).toBeNull();
	});
});

describe("prepaidLowBalanceThreshold", () => {
	it("defaults to 20% of a positive baseline", () => {
		expect(prepaidLowBalanceThreshold(undefined, 1000)).toBeCloseTo(200);
	});

	it("has no threshold without a positive baseline", () => {
		expect(prepaidLowBalanceThreshold(undefined, undefined)).toBeUndefined();
		expect(prepaidLowBalanceThreshold(undefined, 0)).toBeUndefined();
	});

	it("prefers an explicit threshold, including zero", () => {
		expect(prepaidLowBalanceThreshold(50, 1000)).toBe(50);
		expect(prepaidLowBalanceThreshold(0, 1000)).toBe(0);
	});
});

describe("prepaidBalanceTone", () => {
	it("is critical at or below zero", () => {
		expect(prepaidBalanceTone(0, 200)).toBe("critical");
		expect(prepaidBalanceTone(-10, undefined)).toBe("critical");
	});

	it("warns at or below the threshold", () => {
		expect(prepaidBalanceTone(200, 200)).toBe("warning");
		expect(prepaidBalanceTone(201, 200)).toBe("default");
	});

	it("stays default without a threshold", () => {
		expect(prepaidBalanceTone(1, undefined)).toBe("default");
	});
});

describe("prepaidDaysLeft", () => {
	it("floors whole days", () => {
		expect(prepaidDaysLeft(1000, 300)).toBe(3);
		expect(prepaidDaysLeft(100, 300)).toBe(0);
	});

	it("is null without usage or balance", () => {
		expect(prepaidDaysLeft(1000, undefined)).toBeNull();
		expect(prepaidDaysLeft(1000, 0)).toBeNull();
		expect(prepaidDaysLeft(0, 100)).toBeNull();
	});
});

describe("prepaidDaysLeftText", () => {
	it("hides when there is no estimate", () => {
		expect(prepaidDaysLeftText(null, labels, "en-US")).toBeNull();
	});

	it("says less than a day at zero", () => {
		expect(prepaidDaysLeftText(0, labels, "en-US")).toBe(labels.daysLeftNone);
	});

	it("picks the plural form and formats the count", () => {
		expect(prepaidDaysLeftText(1, labels, "en-US")).toBe(
			"About 1 day left at current usage",
		);
		expect(prepaidDaysLeftText(1200, labels, "en-US")).toBe(
			"About 1,200 days left at current usage",
		);
	});
});

describe("prepaidApproveText", () => {
	it("masks the phone when one is entered", () => {
		expect(prepaidApproveText(labels, "KES 500", "0712 345 678")).toBe(
			"Approve the KES 500 top-up on your phone (0712 ···678)",
		);
	});

	it("drops the phone when the field is blank", () => {
		expect(prepaidApproveText(labels, "KES 500", "   ")).toBe(
			"Approve the KES 500 top-up on your phone",
		);
	});
});

describe("createPrepaidMoneyFormat", () => {
	it("formats with the given options and exposes the currency symbol", () => {
		const { formatMoney, currency } = createPrepaidMoneyFormat("en-US", {
			style: "currency",
			currency: "USD",
		});
		expect(formatMoney(1234.5)).toBe("$1,234.50");
		expect(currency).toBe("$");
	});

	it("has no currency for plain numbers", () => {
		const { formatMoney, currency } = createPrepaidMoneyFormat(
			"en-US",
			undefined,
		);
		expect(formatMoney(1234)).toBe("1,234");
		expect(currency).toBeUndefined();
	});

	it("formats minor-unit packs with formatMoney when currency is given", () => {
		const fmt = createPrepaidMoneyFormat(undefined, undefined, "KES");
		expect(fmt.formatMoney(150_000)).toBe("KES 1,500.00");
		expect(fmt.displayAmount(150_000)).toBe(1500);
		expect(fmt.currency).toBe("KES");
		expect(parsePrepaidAmount("1,500", "KES")).toBe(150_000);
		expect(initialPrepaidCustomAmount([50_000], 150_000, "KES")).toBe("1500");
		expect(
			prepaidSelectedAmount(PREPAID_CUSTOM_AMOUNT, "1,500.50", "KES"),
		).toBe(150_050);
	});
});

it("parses exact minor units without rounding excess digits or unsafe amounts", () => {
	expect(parsePrepaidAmount("1,500", "JPY")).toBe(1500);
	expect(parsePrepaidAmount("1.5", "JPY")).toBeNull();
	expect(parsePrepaidAmount("1.234", "KWD")).toBe(1234);
	expect(parsePrepaidAmount("1.2345", "KWD")).toBeNull();
	expect(parsePrepaidAmount("0.0001", "CLF")).toBe(1);
	expect(parsePrepaidAmount("90071992547409.91", "USD")).toBe(
		Number.MAX_SAFE_INTEGER,
	);
	expect(parsePrepaidAmount("90071992547409.92", "USD")).toBeNull();
});
