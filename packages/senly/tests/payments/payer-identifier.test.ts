import { describe, expect, it } from "vitest";

import { maskPayer, payerFits } from "@/core/payments/payer-identifier";
import { payerHash } from "@/core/security/instance-key";

const WALLET = "0x52908400098527886E0F7030069857D2E4169EE7";

describe("payerFits", () => {
	it.each([
		[
			{ type: "phone", value: "254712345678" },
			{ type: "phone", prefixes: ["2547", "2541"] },
			true,
		],
		[
			{ type: "phone", value: "254612345678" },
			{ type: "phone", prefixes: ["2547", "2541"] },
			false,
		],
		[
			{ type: "address", value: WALLET },
			{ type: "phone", prefixes: ["2547"] },
			false,
		],
		[{ type: "address", value: WALLET }, { type: "address" }, true],
		[{ type: "phone", value: "254712345678" }, { type: "address" }, false],
	] as const)("%o against %o is %s", (payer, rule, fits) => {
		expect(payerFits(payer, rule)).toBe(fits);
	});
});

describe("maskPayer", () => {
	it("shows a phone payer as its local prefix and last four digits", () => {
		expect(maskPayer({ type: "phone", value: "254712343813" })).toBe(
			"07••••3813",
		);
	});

	it("shows a wallet address as its first six and last four characters", () => {
		expect(maskPayer({ type: "address", value: WALLET })).toBe(
			"0x5290••••9EE7",
		);
	});

	it("hides a wallet address of ten characters or fewer completely", () => {
		expect(maskPayer({ type: "address", value: "0x12345678" })).toBe("••••");
	});
});

describe("payerHash", () => {
	it("is the hex HMAC of the type and value under the instance's payer key", () => {
		expect(
			payerHash("payer-test-secret", { type: "phone", value: "+254712345678" }),
		).toBe("3640e75b6ab9e71153fe735e8398ef740ccf3ad33bed96e0c8428d0a22631a02");
	});

	it("gives the same value a different hash under another payer type", () => {
		expect(
			payerHash("payer-test-secret", {
				type: "address",
				value: "+254712345678",
			}),
		).toBe("25cd507ec95ad3b2ea2bc1ce835534da399ce1c680de4fbf8029b4863cbc4a2d");
	});
});
