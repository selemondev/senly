import type { WideEvent } from "evlog";
import { afterEach, describe, expect, it } from "vitest";

import {
	createAppLogger,
	flushRuntimeLogs,
	initRuntimeLogger,
} from "../src/logger.js";

const logged = async (
	message: string,
	fields: Record<string, unknown> = {},
): Promise<string> => {
	const events: WideEvent[] = [];
	await initRuntimeLogger("daraja-redaction", {
		drain: (records) => {
			events.push(...records.map((record) => record.event));
		},
		pipeline: false,
		silent: true,
	});
	createAppLogger().info(message, fields);
	await flushRuntimeLogs();
	expect(events).toHaveLength(1);
	return JSON.stringify(events);
};

afterEach(async () => {
	await flushRuntimeLogs();
});

describe(
	"default runtime redaction of Daraja secrets",
	{ concurrent: false },
	() => {
		it.each([
			["client_secret", "cs_live_9f8e7d6c5b4a3921"],
			["initiator_password", "Safaricom999!Initiator"],
			["private_key", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC"],
			["x-api-key", "sk_live_4f3e2d1c0b9a8877"],
			["DARAJA_CONSUMER_SECRET", "cs_env_8a7b6c5d4e3f2a19"],
			["DARAJA_PASS_KEY", "bfb279f9aa9bdbcf158e97dd71a467cd"],
			["DARAJA_INITIATOR_PASSWORD", "EnvInitiatorPass2026"],
		])(
			"never writes the value of a %s field to a log record",
			async (key, value) => {
				const record = await logged("daraja config loaded", {
					details: { [key]: value },
				});

				expect(record).not.toContain(value);
			},
		);
	},
);

describe(
	"default runtime redaction of Daraja phone numbers",
	{ concurrent: false },
	() => {
		it("masks a payer number Daraja sends as a JSON number under PartyA", async () => {
			const record = await logged("transaction status result", {
				details: { PartyA: 254712345678, PartyB: 600000 },
			});

			expect(record).not.toContain("254712345678");
		});

		it("masks a payer number sent as a JSON number in STK CallbackMetadata", async () => {
			const record = await logged("stk callback received", {
				details: {
					CallbackMetadata: {
						Item: [
							{ Name: "Amount", Value: 100 },
							{ Name: "MpesaReceiptNumber", Value: "TJ51ABCDEF" },
							{ Name: "PhoneNumber", Value: 254712345678 },
						],
					},
				},
			});

			expect(record).not.toContain("254712345678");
		});
	},
);

describe(
	"default runtime redaction of Daraja identifiers",
	{ concurrent: false },
	() => {
		it("keeps a 14-digit Daraja Timestamp readable in a log record", async () => {
			const record = await logged("stk push sent", {
				details: { Timestamp: "20261109123400" },
			});

			expect(record).toContain("20261109123400");
		});

		it("keeps a Daraja MerchantRequestID readable in a log record", async () => {
			const record = await logged("stk push accepted", {
				details: { MerchantRequestID: "29115-34620561-3" },
			});

			expect(record).toContain("29115-34620561-3");
		});
	},
);

describe(
	"default runtime redaction of connection strings",
	{ concurrent: false },
	() => {
		it("never writes the password of a database URL inside a log message", async () => {
			const record = await logged(
				"database connect failed for postgres://senly:Pg-Pa55word-2026@db.internal:5432/senly",
			);

			expect(record).not.toContain("Pg-Pa55word-2026");
		});
	},
);

describe(
	"default runtime redaction of party fields and shortcodes",
	{ concurrent: false },
	() => {
		it("masks a customer number under PartyB of a B2C-shaped payload", async () => {
			const record = await logged("reversal result", {
				details: { PartyA: 600000, PartyB: "254712345678" },
			});

			expect(record).not.toContain("254712345678");
		});

		it("keeps a shortcode under PartyA and PartyB readable", async () => {
			const record = await logged("transaction status result", {
				details: { PartyA: 600000, PartyB: 174379 },
			});

			expect(record).toContain("600000");
			expect(record).toContain("174379");
		});
	},
);

describe(
	"default runtime redaction of URL credentials and harmless keys",
	{ concurrent: false },
	() => {
		it.each([
			["postgres://:Empty-User-Pw-1@db.internal:5432/senly", "Empty-User-Pw-1"],
			["redis://cache:p@ss-Word-2@cache.internal:6379/0", "p@ss-Word-2"],
		])("never writes the password in %s", async (url, password) => {
			const record = await logged(`connect failed for ${url}`);

			expect(record).not.toContain(password);
			expect(record).toContain("@");
		});

		it("does not treat a path or query after the host as credentials", async () => {
			const url = "https://shop.example.com:8443/hook?email=a@b.com";
			const record = await logged(`callback registered at ${url}`);

			expect(record).toContain(url);
		});

		it("does not let the password match cross a slash", async () => {
			const message = "see https://a.example:80/docs and mail ops@example.com";
			const record = await logged(message);

			expect(record).toContain(message);
		});

		it("keeps the value of keys that only look sensitive", async () => {
			const record = await logged("paged list", {
				details: { page: 3, token_count: 41, maxTokens: 512 },
			});

			expect(record).toContain('"page":3');
			expect(record).toContain('"token_count":41');
			expect(record).toContain('"maxTokens":512');
		});
	},
);

describe(
	"default runtime masking of card numbers",
	{ concurrent: false },
	() => {
		it.each([
			["4-4-4-4 grouped", "4111 1111 1111 1111", "4111 1111 1111 1111"],
			["dash grouped", "4111-1111-1111-1111", "4111-1111-1111-1111"],
			["Amex 4-6-5", "3782 822463 10005", "3782 822463 10005"],
			["19 digits", "6304000000000000000", "6304000000000000000"],
			["16 digits", "4111111111111111", "4111111111111111"],
		])("masks a %s card number", async (_label, card, raw) => {
			const record = await logged(`charge failed for card ${card}`);

			expect(record).not.toContain(raw);
			expect(record).toContain("****");
		});
	},
);
