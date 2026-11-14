import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentContext } from "@/core/context/create-payment-context";
import type { SenlyOptions } from "@/core/types/init";

const ACTION = "daraja.initiator.missing";

const options = {
	database: {},
	redis: {},
	secret: "5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
} as unknown as SenlyOptions;

const startAndCollectWarnings = async (starts = 1) => {
	await initRuntimeLogger("initiator-warning-test", { silent: true });
	const warnings: { message: string; action: unknown }[] = [];
	const unsubscribe = subscribeToLogs((event) => {
		if (event.action === ACTION) {
			const [entry] = Array.isArray(event.requestLogs) ? event.requestLogs : [];
			warnings.push({ message: String(entry?.message), action: event.action });
		}
	});
	try {
		for (let start = 0; start < starts; start += 1) {
			await createPaymentContext({} as never, options);
		}
		await flushRuntimeLogs();
	} finally {
		unsubscribe();
	}
	return warnings;
};

const setInitiator = (name: string, credential: string, password: string) => {
	vi.stubEnv("DARAJA_INITIATOR_NAME", name);
	vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", credential);
	vi.stubEnv("DARAJA_INITIATOR_PASSWORD", password);
};

describe("startup warning for missing Daraja initiator credentials", () => {
	beforeEach(() => {
		Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("logs one warning that names the three variables, however many starts", async () => {
		setInitiator("", "", "");

		const warnings = await startAndCollectWarnings(2);

		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.message).toContain("DARAJA_INITIATOR_NAME");
		expect(warnings[0]?.message).toContain("DARAJA_SECURITY_CREDENTIAL");
		expect(warnings[0]?.message).toContain("DARAJA_INITIATOR_PASSWORD");
	});

	it("stays quiet with an initiator and a pre-encrypted credential", async () => {
		setInitiator("testapi", "credential", "");

		expect(await startAndCollectWarnings()).toHaveLength(0);
	});

	it("stays quiet with an initiator and a password", async () => {
		setInitiator("testapi", "", "password");

		expect(await startAndCollectWarnings()).toHaveLength(0);
	});

	it("warns when only the credential is set", async () => {
		setInitiator("", "credential", "");

		expect(await startAndCollectWarnings()).toHaveLength(1);
	});

	it("warns when only the initiator name is set", async () => {
		setInitiator("testapi", "", "");

		expect(await startAndCollectWarnings()).toHaveLength(1);
	});
});
