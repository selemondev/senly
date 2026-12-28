import { SenlyError } from "@senly/errors";
import { Currency } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createSenly } from "@/core/index";
import {
	moneyOptionForCurrency,
	validateMoneyOptions,
} from "@/core/init/money-options";
import { resolveSchemaVersion } from "@/core/schemas/registry";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

const baseOptions = (): SenlyOptions =>
	partialFake<SenlyOptions>({
		version: "2026-11-26",
		database: partialFake<SenlyOptions["database"]>({}),
		redis: partialFake<SenlyOptions["redis"]>({}),
		baseURL: "https://example.com",
	});

describe("per-currency money options validation", () => {
	beforeEach(() => {
		vi.stubEnv(
			"SENLY_SECRET",
			"whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});
	test("payouts: { maxAmount: 500000 } fails startup with a message showing [{ amount, currency }]", () => {
		let thrown: unknown;
		try {
			createSenly(
				Object.assign(baseOptions(), {
					payouts: JSON.parse('{"maxAmount":500000}'),
				}),
			);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(SenlyError);
		if (!(thrown instanceof SenlyError)) {
			throw new Error("Expected SenlyError");
		}
		expect(thrown.message).toContain("[{ amount, currency }]");
		expect(thrown.message).toContain("payouts.maxAmount");
	});

	test("bare numbers on payouts.dailyLimit and invoices.minimumPartialPayment fail startup with [{ amount, currency }]", () => {
		expect(() =>
			validateMoneyOptions(JSON.parse('{"payouts":{"dailyLimit":100000}}')),
		).toThrow("[{ amount, currency }]");
		expect(() =>
			validateMoneyOptions(
				JSON.parse('{"invoices":{"minimumPartialPayment":1000}}'),
			),
		).toThrow("[{ amount, currency }]");
	});

	test("rejects duplicate currencies and invalid amounts or currencies", () => {
		expect(() =>
			validateMoneyOptions({
				payouts: {
					maxAmount: [
						{ amount: 50_000, currency: Currency.KES },
						{ amount: 60_000, currency: Currency.KES },
					],
				},
			}),
		).toThrow("more than one entry for KES");

		expect(() =>
			validateMoneyOptions({
				payouts: {
					dailyLimit: [{ amount: 0, currency: Currency.KES }],
				},
			}),
		).toThrow("positive integer");

		expect(() =>
			validateMoneyOptions(
				JSON.parse(
					'{"invoices":{"minimumPartialPayment":[{"amount":500,"currency":"XYZ"}]}}',
				),
			),
		).toThrow("currency");
	});

	test("accepts one { amount, currency } entry per currency and resolves by currency", () => {
		const entries = [
			{ amount: 50_000, currency: Currency.KES },
			{ amount: 500, currency: Currency.USD },
			{ amount: 9, currency: Currency.JPY },
			{ amount: 9876, currency: Currency.KWD },
		] as const;

		expect(() =>
			validateMoneyOptions({
				invoices: { minimumPartialPayment: entries },
				payouts: { maxAmount: entries, dailyLimit: entries },
			}),
		).not.toThrow();

		expect(moneyOptionForCurrency(entries, Currency.KES)).toBe(50_000);
		expect(moneyOptionForCurrency(entries, Currency.USD)).toBe(500);
		expect(moneyOptionForCurrency(entries, Currency.JPY)).toBe(9);
		expect(moneyOptionForCurrency(entries, Currency.KWD)).toBe(9876);
		expect(moneyOptionForCurrency(entries, Currency.NGN)).toBeUndefined();
		expect(moneyOptionForCurrency(undefined, Currency.KES)).toBeUndefined();
	});
});

test("invoice limits do not widen the currencies on the November API", () => {
	const previous = resolveSchemaVersion("2026-11-26").publishedCurrencySchema;
	const current = resolveSchemaVersion("2026-12-27").publishedCurrencySchema;
	expect(previous.options).toEqual(["KES", "USD"]);
	for (const code of [Currency.JPY, Currency.KWD, Currency.NGN]) {
		expect(() =>
			validateMoneyOptions({
				invoices: { minimumPartialPayment: [{ currency: code, amount: 1 }] },
			}),
		).not.toThrow();
		expect(previous.safeParse(code).success).toBe(false);
		expect(current.parse(code)).toBe(code);
	}
});
