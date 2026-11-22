import { redactStringValue } from "@senly/logger";
import { describe, expect, test } from "vitest";

import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import { registerInstanceSecrets } from "@/core/runtime/logging";

describe("registerInstanceSecrets", () => {
	test("redacts the webhook secret and catalogue secret variables, not public ones", () => {
		registerInstanceSecrets(
			"instance-webhook-secret-8812",
			{
				DARAJA_CONSUMER_SECRET: "consumer-secret-value-4471",
				DARAJA_PASS_KEY: "pass-key-value-90213",
				DARAJA_BUSINESS_SHORT_CODE: "17439201",
			},
			PROVIDER_CATALOG,
		);

		expect(
			redactStringValue(
				"instance-webhook-secret-8812 consumer-secret-value-4471 pass-key-value-90213 17439201",
			),
		).toBe("[redacted] [redacted] [redacted] 17439201");
	});
});

describe("registerInstanceSecrets with secret references", () => {
	test("registers nothing for an op:// DATABASE_URL and does not throw", () => {
		const previous = process.env.DATABASE_URL;
		process.env.DATABASE_URL = "op://vault/senly/database-url";
		try {
			expect(() =>
				registerInstanceSecrets("instance-webhook-secret-8812", {}, []),
			).not.toThrow();
			expect(redactStringValue("op://vault/senly/database-url")).toBe(
				"op://vault/senly/database-url",
			);
		} finally {
			if (previous === undefined) delete process.env.DATABASE_URL;
			else process.env.DATABASE_URL = previous;
		}
	});
});
