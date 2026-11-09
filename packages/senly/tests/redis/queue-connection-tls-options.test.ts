import { describe, expect, test } from "vitest";

import { resolveQueueConnection } from "@/core/redis/queue-connection";

describe("resolveQueueConnection TLS", () => {
	test("keeps the app client's TLS CA, servername and rejectUnauthorized on the queue connection", () => {
		const tls = {
			ca: "-----BEGIN CERTIFICATE-----\nprivate-ca\n-----END CERTIFICATE-----",
			servername: "redis.billing.internal",
			rejectUnauthorized: true,
		};
		const raw = { options: { host: "10.20.0.5", port: 6380, tls } };

		expect(resolveQueueConnection(raw)).toMatchObject({ tls });
	});
});
