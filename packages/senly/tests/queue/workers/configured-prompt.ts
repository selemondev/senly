import { PaymentIntentStatus } from "@senly/shared";
import { vi } from "vitest";

import {
	type NeutralJobDependencies,
	handleAttemptCheck,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	createRuntimeEvents,
	type SenlyRuntimeEvent,
} from "@/core/runtime/events";
import type { PaymentContext, InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createDarajaRegistry } from "@/test-support/daraja";
import { withInitiationClaim } from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";

export const ack = {
	ResponseCode: "0",
	MerchantRequestID: "merchant-1",
	CheckoutRequestID: "checkout-1",
};
export const invalidPhone = () =>
	Response.json(
		{
			errorCode: "400.002.02",
			errorMessage: "Bad Request - Invalid PhoneNumber",
		},
		{ status: 400 },
	);
export const disconnected = () => {
	throw new TypeError("socket hang up");
};

export async function promptJob(
	options: {
		push?: () => Response | Promise<Response>;
		query?: () => Response | Promise<Response>;
	} = {},
) {
	const pushes: string[] = [];
	const queries: string[] = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
			throw new Error("Unexpected host");
		if (init.method === "GET")
			return Response.json({ access_token: "fake", expires_in: 3600 });
		const body = JSON.parse(String(init.body));
		if (url.endsWith("/query")) {
			queries.push(body.CheckoutRequestID);
			return options.query?.() ?? Response.json({ ...ack, ResultCode: "4999" });
		}
		pushes.push(body.CallBackURL);
		return options.push?.() ?? Response.json(ack);
	});
	const paymentRegistry = await createDarajaRegistry();
	const runtimeEvents = createRuntimeEvents();
	const events: SenlyRuntimeEvent[] = [];
	runtimeEvents.subscribe((event) => events.push(event));
	const intent = {
		id: "pi_1",
		status: PaymentIntentStatus.PROCESSING,
		amount: 10000,
		currency: "KES" as const,
		test_clock_id: null,
	};
	const state = withInitiationClaim({
		findPaymentIntentById: async () => structuredClone(intent),
		updatePaymentIntent: async (_, patch) => Object.assign(intent, patch),
	});
	const attempt = await state.createPaymentAttempt({
		payment_intent_id: intent.id,
		provider: "daraja",
		network: "mpesa",
		account: "174379",
		reference: crypto.randomUUID(),
		flow: "PUSH_PROMPT",
		payer_type: "phone",
		payer_identifier: "+254712343813",
		currency: intent.currency,
		amount: intent.amount,
		asset_id: "KES",
		asset_unit: "KES",
		asset_symbol: "KES",
		asset_decimals: 2,
		asset_amount: 10000n,
	});
	const internalAdapter = Object.assign(
		partialFake<InternalAdapter>({
			findPaymentAttempt: async (id) =>
				structuredClone(
					state.paymentAttempts.find((row) => row.id === id) ?? null,
				),
			findPaymentInstanceState: async () => null,
			listProviderNetworkAccounts: async () => [],
			updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
				if (id !== intent.id || !statuses.includes(intent.status)) return null;
				intent.status = data.status;
				return structuredClone(intent);
			},
			createEvent: async (data) => ({ ...data, id: "event-1" }),
			createAuditLog: async () => ({}),
		}),
		state,
	);
	const adapter: DBAdapter = partialFake<DBAdapter>({
		transaction: async (run) => run(adapter),
		findMany: async () => [],
	});
	const context = Object.assign(
		partialFake<PaymentContext>({
			appName: "Acme",
			baseURL: "https://shop.example",
			version: DEFAULT_VERSION,
			secret: crypto.randomUUID() + crypto.randomUUID(),
			options: { version: DEFAULT_VERSION },
		}),
		{ adapter, internalAdapter, paymentRegistry, runtimeEvents },
	);
	const deps: NeutralJobDependencies = {
		context,
		adapter,
		internalAdapter,
		apiVersion: DEFAULT_VERSION,
	};
	const job = {
		attempt_id: attempt.id,
		network: attempt.network,
		explicit_confirmation: true,
	};
	return {
		pushes,
		queries,
		events,
		intent,
		attempt,
		context,
		state,
		deps,
		job,
		send: () => handleAttemptSend(job, deps),
		check: () => handleAttemptCheck(job, deps),
	};
}
