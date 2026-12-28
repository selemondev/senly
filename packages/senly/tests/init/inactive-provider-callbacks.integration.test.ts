import type { Job } from "bullmq";
import { describe, expect, it, vi } from "vitest";

import { sealCallbackIntake } from "@/core/payments/inbound/callback-replay";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { answerIntakeRequest } from "@/core/runtime/intake";
import { sealSecret } from "@/core/security/secret-box";
import type { PaymentContext } from "@/core/types/context";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";

const baseURL = "https://merchant.example.com/api/billing";
const secret =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const add = vi.fn();
const record = vi.fn();
const ctx = partialFake<PaymentContext>({
	baseURL,
	secret,
	serving: { status: "ready" },
	options: { plugins: [] },
	paymentRegistry: new ProviderRegistry(),
	internalQueues: { callbackIntake: { add } },
	internalAdapter: { createProviderEventRecord: record },
});

describe("unregistered callback routes", () => {
	it.each([
		"payment_intents/callback",
		"providers/daraja/c2b/confirmation",
		"providers/daraja/c2b/validation",
	])("does not accept or replay %s without a registration", async (path) => {
		const request = new Request(baseURL + "/" + path, {
			method: "POST",
			body: "{}",
		});
		expect(await answerIntakeRequest(ctx, request)).toBeNull();
		expect(add).not.toHaveBeenCalled();
		const sealed = sealCallbackIntake(
			{
				method: "POST",
				path: path + "?t=token",
				headers: {
					"content-type": "application/json",
					"content-length": null,
					"user-agent": null,
				},
				body: "{}",
				source_ip: "192.0.2.4",
				received_at: Date.now(),
			},
			secret,
		);
		const replay = replayCallbackIntake(ctx);
		const failure = await replay(
			partialFake<Job<CallbackIntakeJobData>>({
				id: "missing",
				data: { sealed, size: 2 },
			}),
		).catch((error) => error);
		expect(isUnrecoverableError(failure)).toBe(true);
		expect(failure.message).toContain("not registered");
	});

	it("leaves a verified event retryable until its original provider is configured again", async () => {
		const sealed = sealSecret(
			JSON.stringify({
				source: {
					registration: "shop",
					providerId: "demo",
					account: "account",
					merchant: "default",
					mode: "live",
					testClock: null,
				},
				route: "event",
				eventId: "event-1",
				reference: null,
				evidence: null,
				facts: [],
			}),
			secret,
			"callback-intake",
		);
		const replay = replayCallbackIntake(ctx);
		const failure = await replay(
			partialFake<Job<CallbackIntakeJobData>>({
				id: "missing",
				data: { kind: "provider_event", sealed, size: sealed.length },
			}),
		).catch((error) => error);
		expect(failure).toBeInstanceOf(Error);
		expect(failure.message).toContain(
			"provider account or callback has changed",
		);
		expect(isUnrecoverableError(failure)).toBe(false);
		expect(record).not.toHaveBeenCalled();
	});
});
