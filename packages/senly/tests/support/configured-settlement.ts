import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";

import {
	createProviderRegistry,
	definePaymentProvider,
	defineProviderError,
	type RefundInput,
} from "@senly/provider";
import type { TransferProvider } from "@senly/provider";
import { daraja, darajaErrors } from "@senly/provider/daraja";
import { afterAll, beforeAll } from "vitest";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import {
	openPromptRound,
	isLivePaymentAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import { isConfiguredCharge } from "@/core/payments/configured-charge";
import { configuredRefundSource } from "@/core/payments/configured-refund";
import { configuredCallbacks } from "@/core/payments/inbound/configured";
import { createPaymentRegistry } from "@/core/payments/provider-registry";
import { buildProviderCatalog } from "@/core/providers/catalog";
import { inspectConfigured } from "@/core/providers/configured";
import {
	handleAttemptSend,
	handleAttemptCheck,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	handleRefundSend,
	handleRefundCheck,
} from "@/core/queue/workers/neutral-refunds";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDatabase } from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";

const account = "600000";
const token = randomBytes(32).toString("hex");
const issuing = new AsyncLocalStorage<string>();
const outcome = z.object({
	provider_event_id: z.string(),
	provider_transaction_id: z.string(),
	result_code: z.union([z.number(), z.string()]),
	amount: z.number().optional(),
	provider_receipt_number: z.string().optional(),
});
const accepted = z.object({
	reference: z.string(),
	providerReference: z.string(),
	amount: z.number(),
	currency: z.literal("KES"),
	sentAt: z.number(),
});
export async function createSettlementFixture(
	id: "daraja" | "wallet" = "daraja",
	transfers: Record<string, TransferProvider> = {},
) {
	const refundOutcome = new AsyncLocalStorage<"succeeded" | "failed">();
	const issuedRefunds = new Map<
		string,
		{ request: RefundInput; outcome: "succeeded" | "failed"; at: Date }
	>();
	const channel = id === "daraja" ? "mpesa" : "wallet";
	const provider = definePaymentProvider({
		id,
		name: "Test wallet",
		version: 1,
		methods:
			id === "daraja"
				? daraja().methods
				: {
						wallet: {
							name: "Test wallet",
							type: "mobile_money",
							network: "wallet",
							flow: "PUSH_PROMPT",
							currencies: ["KES"],
						},
					},
		...(id === "daraja"
			? { errors: darajaErrors, paymentErrors: daraja().paymentErrors }
			: {
					errors: defineProviderError("wallet", {
						declined: {
							code: "WALLET_REFUND_DECLINED",
							message: "The refund was declined.",
							action: "Review the refund.",
							match: { refund: ["1"] },
						},
						cancelled: {
							code: "WALLET_CANCELLED",
							message: "The payment was cancelled.",
							action: "Retry when ready.",
							match: { collect: ["1032"] },
						},
					}),
				}),
		callbacks: { payment: { kind: "event", method: "POST", path: "/payment" } },
		create() {
			return {
				account,
				refund: {
					async send(request) {
						const outcome = refundOutcome.getStore();
						if (outcome && !issuedRefunds.has(request.reference))
							issuedRefunds.set(request.reference, {
								request,
								outcome,
								at: new Date(),
							});
						return {
							kind: "started",
							providerReference: "refund-" + request.reference,
						};
					},
					async query({ reference, providerReference }) {
						const sent = issuedRefunds.get(reference);
						if (!sent) return { status: "pending" };
						if (providerReference !== "refund-" + reference)
							return { status: "review", reason: "conflicting_evidence" };
						const proof = {
							reference,
							providerReference,
							account,
							money: sent.request.money,
							originalTransactionId: sent.request.originalTransactionId,
						};
						return sent.outcome === "succeeded"
							? {
									...proof,
									status: "succeeded",
									transactionId: "reversal-" + reference,
									occurredAt: sent.at,
								}
							: { ...proof, status: "failed", providerCode: "1" };
					},
				},
				collect: {
					async send({ money, reference }) {
						const providerReference = issuing.getStore();
						if (!providerReference)
							throw new Error("Missing test wallet reference");
						return {
							kind: "started",
							providerReference,
							evidence: JSON.stringify({
								...money,
								reference,
								providerReference,
								sentAt: Date.now(),
							}),
							nextAction: {
								type: "approve_on_phone",
								expiresAt: new Date(Date.now() + 300000),
							},
						};
					},
					async query({ reference, providerReference, evidence }) {
						if (!providerReference || !evidence?.length)
							throw new Error(
								"The test wallet did not receive the prompt evidence",
							);
						const original = accepted.parse(JSON.parse(evidence[0]!));
						if (
							original.reference !== reference ||
							original.providerReference !== providerReference
						)
							throw new Error("The test wallet received an unrelated payment");
						const report = evidence
							.slice(1)
							.map((raw) => outcome.parse(JSON.parse(raw)))
							.find((row) => row.provider_transaction_id === providerReference);
						if (!report) return { status: "pending" };
						const proof = {
							reference,
							providerReference,
							account,
							channel,
							money: {
								amount: report.amount ?? original.amount,
								currency: original.currency,
							},
						};
						if (String(report.result_code) !== "0")
							return {
								...proof,
								status: "failed",
								providerCode: String(report.result_code),
							};
						return {
							...proof,
							status: "succeeded",
							transactionId:
								report.provider_receipt_number ?? providerReference,
							occurredAt: new Date(original.sentAt),
						};
					},
				},
				callbacks: {
					payment: {
						verify: ({ headers }) => headers.get("x-test-token") === token,
						handle: ({ body }) => {
							const event = outcome.parse(
								JSON.parse(new TextDecoder().decode(body)),
							);
							return {
								response: new Response(),
								eventId: event.provider_event_id,
								evidence: JSON.stringify(event),
								facts: [
									{
										kind: "attempt_hint",
										providerReference: event.provider_transaction_id,
									},
								],
							};
						},
					},
				},
			};
		},
	});
	const definition = provider();
	const { input, report, baseURL } = inspectConfigured({
		providers: { [id]: definition, ...transfers },
		mode: "test",
		baseURL: "https://example.test",
	});
	const registry = await createProviderRegistry({
		providers: input.providers,
		mode: input.mode,
		baseURL,
	});
	const settlementRegistry = createPaymentRegistry(
		{ registry, report },
		input.providers,
		buildProviderCatalog(input),
	);
	const accept = configuredCallbacks(registry);
	let restore: (() => void) | undefined;
	beforeAll(() => {
		restore = installCatalog(input);
	});
	afterAll(async () => {
		restore?.();
		settlementRegistry.shutdown();
		await registry.shutdown();
	});

	async function prompt(context: PaymentContext, job: PaymentCallbackJobData) {
		const { adapter, internalAdapter: store } = context;
		return runWithTransaction(
			adapter,
			async () => {
				await store.lockPaymentIntent(job.payment_intent_id);
				const intent = await store.findPaymentIntentById(job.payment_intent_id);
				if (!intent) throw new Error("Expected an existing payment intent");
				const attempts = await store.listPaymentAttemptsForIntent(intent.id);
				const prior = attempts.find(
					(row) => row.provider_reference === job.provider_transaction_id,
				);
				if (prior) return prior;
				const active = attempts.find(isLivePaymentAttempt);
				if (active) return active;
				if (intent.status !== "PROCESSING")
					throw new Error("A prompt requires a processing intent");
				return openPromptRound(
					context,
					{ ...intent, provider: job.provider },
					{ dunningAttempt: null },
				);
			},
			{ requireTransaction: true },
		);
	}

	async function initiateConfiguredPrompt(
		context: PaymentContext,
		job: PaymentCallbackJobData,
	) {
		const apiVersion = context.options.version;
		if (job.provider !== id || job.provider_account_id !== account)
			throw new Error("Unknown test wallet account");
		const ctx = {
			...context,
			paymentRegistry: settlementRegistry,
			secret: context.secret ?? token,
		};
		const attempt = await prompt(ctx, job);
		const request = { attempt_id: attempt.id, network: attempt.network };
		if (!isConfiguredCharge(attempt)) {
			const sent = await issuing.run(job.provider_transaction_id, () =>
				handleAttemptSend(
					{ ...request, explicit_confirmation: true },
					{
						context: ctx,
						internalAdapter: ctx.internalAdapter,
						adapter: ctx.adapter,
						apiVersion,
					},
				),
			);
			if (sent.status !== "started" && sent.status !== "already_sent")
				throw new Error(
					"The test wallet did not send the payment prompt: " + sent.status,
				);
		}
		return { ctx, request };
	}
	async function settleConfiguredPrompt(
		context: PaymentContext,
		job: PaymentCallbackJobData,
	) {
		const { ctx, request } = await initiateConfiguredPrompt(context, job);
		const response = await accept(
			{ ...ctx, internalQueues: undefined },
			new Request(registry.callbacks[0]!.url, {
				method: "POST",
				headers: { "x-test-token": token, "content-type": "application/json" },
				body: JSON.stringify(job),
			}),
		);
		if (!response?.ok)
			throw new Error(
				"The test wallet callback failed with status " + response?.status,
			);
		return handleAttemptCheck(request, {
			context: ctx,
			internalAdapter: ctx.internalAdapter,
			adapter: ctx.adapter,
			apiVersion: ctx.options.version,
		});
	}
	async function settlePurchase(
		context: PaymentContext,
		intent: { id: string; amount: number },
	) {
		const confirmed = await context.internalAdapter.confirmPaymentIntent(
			intent.id,
		);
		if (!confirmed) throw new Error("Could not confirm the payment");
		await settleConfiguredPrompt(context, {
			provider: definition.id,
			provider_account_id: account,
			payment_intent_id: stripPrefix(intent.id),
			provider_transaction_id: randomUUID(),
			provider_receipt_number: randomUUID(),
			provider_event_id: randomUUID(),
			provider_event_payload_hash: randomUUID(),
			result_code: 0,
			result_description: "Success",
			amount: intent.amount,
		});
	}
	async function settleConfiguredRefund(
		context: PaymentContext,
		refundId: string,
		outcome: "succeeded" | "failed" = "succeeded",
	) {
		const deps = {
			context,
			internalAdapter: context.internalAdapter,
			adapter: context.adapter,
			apiVersion: context.options.version,
		};
		const sent = await refundOutcome.run(outcome, () =>
			handleRefundSend({ refund_id: refundId }, deps),
		);
		if (sent.status === "skipped") return sent;
		if (sent.status !== "started")
			throw new Error(
				"Expected a configured refund to start, got " + sent.status,
			);
		return handleRefundCheck({ refund_id: refundId, attempt: 0 }, deps);
	}
	function successfulRefunds(transactionId: string) {
		return Array.from(issuedRefunds.values())
			.filter(
				({ request, outcome }) =>
					outcome === "succeeded" &&
					request.originalTransactionId === transactionId,
			)
			.map(({ request }) => request.money);
	}
	async function createSettlementDatabase(
		context: () => PaymentContext,
		secret: string,
	) {
		const db = await createTestDatabase(
			DEFAULT_VERSION,
			() => settlementRegistry,
		);
		const internalAdapter = createInternalAdapter(db.adapter, {
			apiVersion: DEFAULT_VERSION,
			instanceSecret: secret,
			paymentRegistry: () => settlementRegistry,
			paymentErrorRegistry: () => settlementRegistry,
			runningPaymentMode: () => settlementRegistry.activation?.mode ?? "none",
			amountRules: (currency) =>
				settlementRegistry.router().amountRules(currency),
			amountRulesForProvider: (provider, currency) =>
				settlementRegistry.router().amountRulesForProvider(provider, currency),
			runningNetworkAccount: (provider, network) =>
				settlementRegistry.networkAccount(provider, network),
			promptTiming: (provider, testClockId) =>
				settlementRegistry.timing(provider, testClockId),
			prepareRefund: async ({ intentId, provider, amount }) => {
				const ctx = context();
				const intent =
					await ctx.internalAdapter.findPaymentIntentById(intentId);
				if (!intent) throw new Error("Missing payment for test refund");
				const source = await configuredRefundSource(ctx, intent);
				if (source.provider !== provider)
					throw new Error("Unexpected refund provider");
				return source.prepare(amount);
			},
		});
		return { ...db, internalAdapter };
	}
	return {
		provider: definition,
		settlementRegistry,
		createSettlementDatabase,
		successfulRefunds,
		settleConfiguredRefund,
		settlePurchase,
		settleConfiguredPrompt,
		initiateConfiguredPrompt,
	};
}
