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
