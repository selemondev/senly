import { describe, expect, it } from "vitest";

import { resolveMonetaryImpact } from "../src/security/money-impact";
import { PolicyGate } from "../src/security/policy-gate";

const record = async () => ({ amount: 100, amount_due: 100, currency: "KES" });
const gate = new PolicyGate({
	mode: "operate",
	currencyCapsMinorUnits: { KES: 1000 },
});

describe("mutation classifications", () => {
	it.each([
		["POST", "/plugins/bonus/grant", undefined],
		["POST", "/v2/refunds", { amount: 1, currency: "KES" }],
		["DELETE", "/subscriptions/sub", undefined],
		["POST", "/benefit_grants", {}],
		[
			"POST",
			"/customers//balance_transactions",
			{ amount: 1, currency: "KES" },
		],
		["POST", "/invoices/in/pay", { amount: "1" }],
		["POST", "/invoices/in/pay", { amount: -1 }],
		[
			"POST",
			"/credit_notes",
			{ amount: 1, lines: [{ amount: 50 }], invoice_id: "in" },
		],
		["PATCH", "/payment_intents", { amount: 1, currency: "KES" }],
		["POST", "/invoices/in/pay", null],
	] as const)("requires review for %s %s", async (method, path, body) => {
		const money = await resolveMonetaryImpact({ method, path, body }, record);
		expect(money.kind).toBe("unknown");
		expect(
			gate.evaluate({ httpMethod: method, path, dryRun: false, money }).status,
		).toBe("approval_required");
	});
	it("requires approval if a tool omitted its classification", () => {
		expect(
			gate.evaluate({ httpMethod: "POST", path: "/new", dryRun: false }).status,
		).toBe("approval_required");
	});
	it.each([
		["/payment_intents", { amount: 100, currency: "KES" }],
		["/payment_intents/pi/confirm", undefined],
		["/payment_intents/pi/external_reversals", { amount: 100 }],
		["/payouts", { amount: 100, currency: "KES" }],
		["/payouts/po/process", undefined],
		["/refunds", { payment_intent_id: "pi" }],
		["/refunds/re/process", undefined],
		[
			"/credit_notes",
			{ invoice_id: "in", lines: [{ amount: 75 }, { amount: 25 }] },
		],
		["/customers/cus/balance_transactions", { amount: -100, currency: "KES" }],
		["/invoices/in/pay", undefined],
	] as const)("resolves the reviewed amount on POST %s", async (path, body) => {
		expect(
			await resolveMonetaryImpact({ method: "POST", path, body }, record),
		).toEqual({
			kind: "known",
			impacts: [{ amountMinorUnits: 100, currency: "KES" }],
		});
	});
	it("allows only a bodyless reporting deletion as non-monetary", async () => {
		const request = { method: "DELETE", path: "/invoices/in/reporting" };
		expect(await resolveMonetaryImpact(request, record)).toEqual({
			kind: "none",
		});
		expect(
			(await resolveMonetaryImpact({ ...request, body: { amount: 1 } }, record))
				.kind,
		).toBe("unknown");
	});
});
