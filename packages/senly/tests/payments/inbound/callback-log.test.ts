import { ProviderCallbackOutcome } from "@senly/shared";
import { describe, expect, it, vi } from "vitest";

import {
	closeCallbackLog,
	recordCallbackOutcome,
} from "@/core/payments/inbound/callback-log";
import type { ProviderCallbackPatch } from "@/core/types/context";

type UpdateCall = {
	id: string;
	patch: ProviderCallbackPatch;
	options?: { fromOutcomes?: ProviderCallbackOutcome[] };
};

const callbackLogContext = (stored: ProviderCallbackOutcome) => {
	const calls: UpdateCall[] = [];
	const updateProviderCallback = vi.fn(
		async (
			id: string,
			patch: ProviderCallbackPatch,
			options?: { fromOutcomes?: ProviderCallbackOutcome[] },
		) => {
			calls.push({ id, patch, options });
			return !options?.fromOutcomes || options.fromOutcomes.includes(stored);
		},
	);
	return {
		calls,
		context: {
			internalAdapter: {
				createProviderCallback: vi.fn(async () => ({ id: "cb_1" })),
				updateProviderCallback,
			},
			logger: { warn: vi.fn() },
		},
	};
};

const log = { id: "cb_1", startedAt: Date.now() };

describe("recordCallbackOutcome", () => {
	it("settles a callback log row only while it is received", async () => {
		const { calls, context } = callbackLogContext(
			ProviderCallbackOutcome.RECEIVED,
		);
		await recordCallbackOutcome(context, "cb_1", {
			outcome: ProviderCallbackOutcome.DUPLICATE,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.patch.outcome).toBe(ProviderCallbackOutcome.DUPLICATE);
		expect(calls[0]?.options).toEqual({
			fromOutcomes: [ProviderCallbackOutcome.RECEIVED],
		});
	});
});

describe("closeCallbackLog", () => {
	it("records the response without an outcome when the route leaves the row received", async () => {
		const { calls, context } = callbackLogContext(
			ProviderCallbackOutcome.PROCESSED,
		);
		await closeCallbackLog(context, log, {
			outcome: ProviderCallbackOutcome.RECEIVED,
			http_status: 200,
			response_body: { ResultCode: 0 },
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.options).toBeUndefined();
		expect(calls[0]?.patch).not.toHaveProperty("outcome");
		expect(calls[0]?.patch.http_status).toBe(200);
	});

	it("settles a received row with the route's outcome and response in one write", async () => {
		const { calls, context } = callbackLogContext(
			ProviderCallbackOutcome.RECEIVED,
		);
		await closeCallbackLog(context, log, {
			outcome: ProviderCallbackOutcome.UNMATCHED,
			http_status: 200,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.options).toEqual({
			fromOutcomes: [ProviderCallbackOutcome.RECEIVED],
		});
		expect(calls[0]?.patch).toMatchObject({
			outcome: ProviderCallbackOutcome.UNMATCHED,
			http_status: 200,
			response_body: null,
		});
	});

	it("keeps an outcome a job already recorded and still stores the response", async () => {
		const { calls, context } = callbackLogContext(
			ProviderCallbackOutcome.PROCESSED,
		);
		await closeCallbackLog(context, log, {
			outcome: ProviderCallbackOutcome.FAILED,
			outcome_code: "internal_error",
			http_status: 500,
			dropBody: true,
		});
		expect(calls).toHaveLength(2);
		const [, response] = calls;
		expect(response?.options).toBeUndefined();
		expect(response?.patch).not.toHaveProperty("outcome");
		expect(response?.patch).not.toHaveProperty("outcome_code");
		expect(response?.patch).toMatchObject({
			http_status: 500,
			response_body: null,
			body: null,
			body_sha256: null,
			body_truncated: false,
		});
	});
});
