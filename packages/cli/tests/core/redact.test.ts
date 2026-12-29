import { describe, expect, it } from "vitest";

import { plain, redact, urlWithoutPassword } from "../../src/core/redact";

describe("redact", () => {
	it("drops the password from connection strings in text", () => {
		expect(
			redact(
				"connect ECONNREFUSED postgres://app:s3cr3t@db.internal:5432/shop",
			),
		).toBe("connect ECONNREFUSED postgres://app@db.internal:5432/shop");
		expect(redact("mysql://root:p%40ss@localhost/shop failed")).toBe(
			"mysql://root@localhost/shop failed",
		);
	});

	it("hides webhook secrets and bearer tokens", () => {
		expect(redact("secret whsec_AbC123+/=_-xyz rejected")).toBe(
			"secret whsec_… rejected",
		);
		expect(redact("Authorization: Bearer abcdefghijkl123")).toBe(
			"Authorization: Bearer …",
		);
	});

	it("hides Paystack credentials in messages and quoted fields", () => {
		expect(redact('{"PAYSTACK_SECRET_KEY":"one two"}')).toBe(
			'{"PAYSTACK_SECRET_KEY":…}',
		);
		expect(
			redact(
				'{"PAYSTACK_CALLBACK_URL":\n "https://shop.example/?token=secret"}',
			),
		).toBe('{"PAYSTACK_CALLBACK_URL":\n …}');
		expect(redact("rejected sk_test_abc-123")).toBe("rejected sk_test_…");
		expect(redact("PAYSTACK_WEBHOOK_SECRET=private")).toBe(
			"PAYSTACK_WEBHOOK_SECRET=…",
		);
		expect(plain("PAYSTACK_WEBHOOK_SECRET:\n  synthetic value\nfailed")).toBe(
			"PAYSTACK_WEBHOOK_SECRET:\n  …\nfailed",
		);
		for (const prefix of [
			"PAYSTACK_SECRET_KEY=\n",
			"PAYSTACK_SECRET_KEY=foo ",
		]) {
			expect(
				plain(prefix + "PAYSTACK_WEBHOOK_SECRET:\n  synthetic value"),
			).not.toContain("synthetic");
		}
	});

	it("hides Daraja keys by name", () => {
		expect(redact("DARAJA_CONSUMER_SECRET=abc123def")).toBe(
			"DARAJA_CONSUMER_SECRET=…",
		);
		expect(redact('consumerSecret: "abc123def"')).not.toContain("abc123def");
		expect(redact("passkey=bfb279f9aa9bdbcf158e97dd71a467cd")).toBe(
			"passkey=…",
		);
	});

	it("hides payer and recipient identifiers by name", () => {
		const wallet = "0x52908400098527886E0F7030069857D2E4169EE7";
		expect(redact(`payer_identifier=${wallet}`)).toBe("payer_identifier=…");
		expect(redact(`recipient_identifier="${wallet}"`)).not.toContain(wallet);
		expect(redact(`payer_address: "${wallet}"`)).not.toContain(wallet);
		expect(redact(JSON.stringify({ payer_identifier: wallet }))).not.toContain(
			wallet,
		);
		expect(
			redact(JSON.stringify({ recipient_identifier: wallet })),
		).not.toContain(wallet);
		expect(redact(JSON.stringify({ payer_address: wallet }))).not.toContain(
			wallet,
		);
		expect(redact(JSON.stringify({ payerAddress: wallet }))).not.toContain(
			wallet,
		);
	});

	it("leaves ordinary text alone", () => {
		expect(redact("Couldn't reach https://localhost:3000/api")).toBe(
			"Couldn't reach https://localhost:3000/api",
		);
	});
});

describe("plain", () => {
	it("removes escape sequences and control characters as well as secrets", () => {
		expect(plain("\u001b[31mred\u001b[39m\u0007 whsec_abc\u0000done")).toBe(
			"red whsec_…done",
		);
	});

	it("keeps tabs and newlines", () => {
		expect(plain("a\tb\nc")).toBe("a\tb\nc");
	});
});

describe("urlWithoutPassword", () => {
	it("keeps the user and host and drops the password", () => {
		expect(
			urlWithoutPassword("postgres://app:s3cr3t@db.internal:5432/shop"),
		).toBe("postgres://app@db.internal:5432/shop");
	});

	it("passes through text that is not a URL after redaction", () => {
		expect(urlWithoutPassword("not a url whsec_abc")).toBe("not a url whsec_…");
	});
});

it("redacts every endpoint and the full password in a multiline configuration", () => {
	const text = [
		"SENLY_BASE_RPC_URLS=https://first.example/secret, https://second.example/token",
		"DARAJA_INITIATOR_PASSWORD=one two three",
		"PAYSTACK_CALLBACK_URL=https://shop.example/?id=1,token=secret",
		"configuration failed",
	].join("\n");
	expect(redact(text)).toBe(
		"SENLY_BASE_RPC_URLS=…\nDARAJA_INITIATOR_PASSWORD=…\nPAYSTACK_CALLBACK_URL=…\nconfiguration failed",
	);
});
