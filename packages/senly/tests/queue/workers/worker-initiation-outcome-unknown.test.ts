import { afterEach, expect, test, vi } from "vitest";

import { handleAttemptSend } from "@/core/queue/workers/neutral-payment-jobs";

import { ack, disconnected, promptJob } from "./configured-prompt";

afterEach(() => {
	vi.unstubAllGlobals();
});

test("an abort after dispatch leaves the prompt unknown even when the gateway accepts it later", async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	const { job, deps, send, attempt, pushes } = await promptJob({
		push: () => {
			started.resolve();
			return release.promise;
		},
	});
	const controller = new AbortController();
	const first = handleAttemptSend(job, { ...deps, signal: controller.signal });
	await started.promise;
	controller.abort();
	const result = await first;
	release.resolve(Response.json(ack));
	expect(result.status).toBe("outcome_unknown");
	await send();
	expect(attempt).toMatchObject({
		status: "OUTCOME_UNKNOWN",
		provider_reference: null,
		reconciliation_required_at: expect.any(Date),
	});
	expect(pushes).toHaveLength(1);
});

test("a callback for a lost acknowledgement identifies only its original prompt", async () => {
	const { pushes, context, attempt, send, check, queries } = await promptJob({
		push: disconnected,
	});
	await send();
	const url = new URL(pushes[0]!);
	const registry = context.paymentRegistry.configured!;
	const request = {
		path: url.pathname,
		method: "POST",
		sourceIp: "203.0.113.8",
		receivedAt: new Date(),
		headers: new Headers(),
		query: url.searchParams,
		body: new TextEncoder().encode(
			JSON.stringify({
				Body: {
					stkCallback: {
						MerchantRequestID: ack.MerchantRequestID,
						CheckoutRequestID: ack.CheckoutRequestID,
						ResultCode: 0,
						ResultDesc: "Success",
						CallbackMetadata: {
							Item: [
								{ Name: "PhoneNumber", Value: "254712343813" },
								{ Name: "Amount", Value: 100 },
								{ Name: "TransactionDate", Value: 20261223123456 },
								{ Name: "MpesaReceiptNumber", Value: "ABC1234567" },
							],
						},
					},
				},
			}),
		),
	};
	const dispatch = (query: URLSearchParams) =>
		registry.dispatch({ ...request, query }, AbortSignal.timeout(1000));
	expect(await dispatch(new URLSearchParams())).toMatchObject({
		type: "untrusted",
	});
	expect(await dispatch(request.query)).toMatchObject({
		type: "event",
		event: {
			reference: attempt.reference,
			facts: [{ type: "attempt_hint", providerReference: "checkout-1" }],
		},
	});
	await check();
	expect(queries).toHaveLength(0);
	expect(attempt).toMatchObject({
		status: "OUTCOME_UNKNOWN",
		receipt_id: null,
		provider_reference: null,
	});
});
