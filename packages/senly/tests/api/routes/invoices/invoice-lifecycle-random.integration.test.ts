import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	finalizeInvoice,
	markUncollectible,
	payInvoice,
	voidInvoice,
} from "@/core/api/routes/invoices/index";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	assertInvariants,
	conservation,
	integerMoney,
	invoiceArithmetic,
	taxLiability,
} from "@/core/invariants";
import { handleInvoiceDunningSweep } from "@/core/queue/workers/invoices";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";
import type { JsonObject } from "@/test-support/test-clock-harness";

const {
	settlementRegistry: paymentRegistry,
	createSettlementDatabase,
	settleConfiguredPrompt,
	settleConfiguredRefund,
} = await createSettlementFixture("wallet");

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});
const HOUR_MS = 60 * 60 * 1000;
const RANDOM_WAVES = 200;
type Operation = [name: string, run: () => Promise<void>];

const seededRandom = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

const ALLOWED_INVOICE_MOVES = new Map<string, readonly string[]>([
	["DRAFT", ["DRAFT", "OPEN", "PAID", "VOID"]],
	["OPEN", ["OPEN", "PAID", "VOID", "UNCOLLECTIBLE"]],
	["UNCOLLECTIBLE", ["UNCOLLECTIBLE", "PAID", "VOID"]],
	["PAID", ["PAID"]],
	["VOID", ["VOID"]],
]);

const CONSUMING_REFUND_STATUSES: readonly string[] = [
	RefundStatus.PENDING,
	RefundStatus.PROCESSING,
	RefundStatus.SUCCEEDED,
];

describe.skipIf(skip !== null)(
	"randomized invoice, payment and refund sequences (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			const secret = randomUUID();
			kit = await createSettlementDatabase(() => context, secret);
			await kit.internalAdapter.ensureInvoiceNumberSequence();
			const queue = { add: async () => ({ id: randomUUID() }) };
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: {
						get: async () => null,
						consumeAll: async (limits) =>
							limits.map(() => ({ admitted: true, reset: 0 })),
					},
				},
				version: DEFAULT_VERSION,
				appName: "test",
				secret,
				dunning: resolveDunningConfig(undefined),
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: partialFake<InternalQueues>({
					payment: queue,
					invoice: queue,
					subscription: queue,
					email: queue,
					webhook: queue,
				}),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "invoice-random",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
			});
		}, 120_000);

		afterAll(async () => {
			vi.restoreAllMocks();

			await kit?.teardown();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const call = async (
			endpoint: DirectEndpoint,
			input: {
				params?: Record<string, string>;
				body?: JsonObject;
				key?: string;
			},
		): Promise<{ ok: true; body: JsonObject } | { ok: false }> => {
			try {
				// SAFETY: asResponse: true always resolves to a Web Response.
				const response = (await endpoint({
					method: "POST",
					params: input.params ?? {},
					body: input.body ?? {},
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: input.key ? { "idempotency-key": input.key } : {},
					}),
					asResponse: true,
				})) as Response;
				return {
					ok: true,
					// SAFETY: successful route responses return a JSON object body.
					body: (await response.json()) as JsonObject,
				};
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (cause instanceof ApiError && Number(cause.statusCode) < 500) {
					return { ok: false };
				}
				throw cause;
			}
		};

		const readState = async () => {
			const invoices = (
				await kit.pool.query<{
					id: string;
					currency: string;
					status: string;
					subtotal: number;
					tax: number;
					discount: number;
					total: number;
					amount_paid: number;
					amount_due: number;
					payment_intent_id: string | null;
					collection_method: string;
				}>(
					"select id, currency, status, subtotal::int, tax::int, discount::int, total::int, amount_paid::int, amount_due::int, payment_intent_id, collection_method from invoices",
				)
			).rows;
			const intents = (
				await kit.pool.query<{
					id: string;
					currency: string;
					status: string;
					amount: number;
					invoice_id: string | null;
				}>(
					"select id, currency, status, amount, invoice_id from payment_intents",
				)
			).rows;
			const refunds = (
				await kit.pool.query<{
					id: string;
					payment_intent_id: string;
					currency: string;
					amount: number;
					status: string;
					idempotency_key: string | null;
					provider_reference: string | null;
				}>(
					"select id, currency, payment_intent_id, amount, status, idempotency_key, provider_reference from refunds",
				)
			).rows;
			const ledgerLegs = (
				await kit.pool.query<{
					entry_group_id: string;
					account: string;
					direction: "DEBIT" | "CREDIT";
					amount: string;
					currency: string;
					source_type: string;
					source_id: string;
				}>(
					"select entry_group_id, account, direction, amount, currency, source_type, source_id from ledger_entries",
				)
			).rows.map((row) => ({
				entryGroupId: row.entry_group_id,
				account: row.account,
				direction: row.direction,
				amount: Number(row.amount),
				currency: row.currency,
				sourceType: row.source_type,
				sourceId: row.source_id,
			}));
			expect(
				[...invoices, ...intents, ...refunds, ...ledgerLegs].filter(
					(row) => row.currency !== Currency.KES,
				),
			).toEqual([]);
			return { invoices, intents, refunds, ledgerLegs };
		};

		test("every money and status invariant holds after each wave of concurrent operations", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date("2026-05-01T08:00:00.000Z"));
			const random = seededRandom(424_242);
			const pick = <T>(items: readonly T[]): T | undefined =>
				items[Math.floor(random() * items.length)];

			const customers: {
				customer: Awaited<
					ReturnType<typeof kit.internalAdapter.createCustomer>
				>;
				methodId: string;
			}[] = [];
			for (let index = 0; index < 4; index += 1) {
				const phone = `+2547110000${String(index).padStart(2, "0")}`;
				const customer = await kit.internalAdapter.createCustomer({
					email: `random-${index}@example.com`,
					first_name: "Njeri",
					phone_number: phone,
				});
				const method = await kit.internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: phone },
					provider: "wallet",
				});
				customers.push({ customer, methodId: method.id });
			}

			type CallbackIntent = { id: string; amount: number };
			const usedEvents = new Map<
				string,
				{ intent: CallbackIntent; ids: string[] }
			>();
			let eventSeq = 0;

			const createDraft = async () => {
				const owner = pick(customers)!;
				const hasDueDate = random() < 0.5;
				const input: Parameters<
					TestDatabase["internalAdapter"]["createInvoice"]
				>[0] = {
					currency: "KES",
					customer_id: owner.customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
				};
				if (hasDueDate) {
					input.days_until_due = 1 + Math.floor(random() * 3);
				}
				await kit.internalAdapter.createInvoice(input);
			};

			const addLine = async (
				invoiceId: string,
				item = {
					quantity: 1 + Math.floor(random() * 3),
					unit_amount:
						random() < 0.75
							? (1 + Math.floor(random() * 600)) * 100
							: 1 + Math.floor(random() * 60_000),
				},
			) => {
				try {
					await kit.internalAdapter.createInvoiceItem({
						invoice_id: invoiceId,
						description: "Service",
						...item,
						currency: Currency.KES,
					});
				} catch (error) {
					if (
						!(error instanceof ApiError) ||
						error.errorCode !== "INVOICE_NOT_DRAFT" ||
						error.statusCode !== 409
					) {
						throw error;
					}
				}
			};

			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const payInvoiceRoute = payInvoice(rateLimiters) as DirectEndpoint;
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const createRefundRoute = createRefund(rateLimiters) as DirectEndpoint;
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const processRefundRoute = processRefund(rateLimiters) as DirectEndpoint;
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const finalizeInvoiceRoute = finalizeInvoice(
				rateLimiters,
			) as DirectEndpoint;
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const markUncollectibleRoute = markUncollectible(
				rateLimiters,
			) as DirectEndpoint;
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const voidInvoiceRoute = voidInvoice(rateLimiters) as DirectEndpoint;

			const invoiceAction = (route: DirectEndpoint, id: string) => async () => {
				await call(route, { params: { id: addPrefix("invoices", id) } });
			};

			const pay = async (invoiceId: string) => {
				const { rows } = await kit.pool.query<{ customer_id: string }>(
					"select customer_id from invoices where id = $1",
					[invoiceId],
				);
				const owner = customers.find(
					(entry) => stripPrefix(entry.customer.id) === rows[0]?.customer_id,
				)!;
				await call(payInvoiceRoute, {
					params: { id: addPrefix("invoices", invoiceId) },
					body: { payment_method_id: owner.methodId },
					key: randomUUID(),
				});
			};

			const callback = async (
				intent: CallbackIntent,
				outcome?: "ok" | "ko",
			) => {
				const previous = usedEvents.get(intent.id)?.ids ?? [];
				eventSeq += 1;
				const finalEventId =
					previous.length > 0 && random() < 0.25
						? pick(previous)!
						: `EVT_${intent.id}_${eventSeq}_${outcome ?? (random() < 0.65 ? "ok" : "ko")}`;
				previous.push(finalEventId);
				usedEvents.set(intent.id, { intent, ids: previous });
				const success = finalEventId.endsWith("_ok");
				await settleConfiguredPrompt(context, {
					provider: "wallet",
					provider_account_id: "600000",
					payment_intent_id: intent.id,
					provider_transaction_id: `ws_CO_${intent.id}`,
					provider_event_id: finalEventId,
					provider_event_payload_hash: `hash_${finalEventId}`,
					result_code: success ? 0 : 1032,
					result_description: success ? "Success" : "Cancelled",
					amount: intent.amount,
				});
			};

			const refund = async (
				intent: { id: string; amount: number },
				consumed: number,
				mode: "full" | "random" = "random",
			) => {
				const remaining = intent.amount - consumed;
				if (remaining <= 0) return;
				const wholeShillings = Math.floor(remaining / 100);
				const amount =
					mode === "full" || random() < 0.4 || wholeShillings === 0
						? remaining
						: (1 + Math.floor(random() * wholeShillings)) * 100;
				const created = await call(createRefundRoute, {
					body: {
						payment_intent_id: addPrefix("payment_intents", intent.id),
						amount,
					},
					key: randomUUID(),
				});
				if (!created.ok) return;
				await call(processRefundRoute, {
					params: { id: String(created.body.id) },
				});
			};

			const settleRefund = async (
				refundId: string,
				outcome: "succeeded" | "failed" = random() < 0.7
					? "succeeded"
					: "failed",
			) => {
				await settleConfiguredRefund(context, refundId, outcome);
			};
			const sweep = async () => {
				await handleInvoiceDunningSweep(
					context,
					kit.internalAdapter,
					context.internalQueues!,
					kit.adapter,
					DEFAULT_VERSION,
				);
			};

			const statusHistory = new Map<string, string>();
			let state = await readState();
			const randomWave = (): Operation[] => {
				const drafts = state.invoices.filter((row) => row.status === "DRAFT");
				const open = state.invoices.filter((row) => row.status === "OPEN");
				const linked = state.intents.filter((row) => row.invoice_id);
				const inFlight = linked.filter(
					(row) => row.status === PaymentIntentStatus.PROCESSING,
				);
				const succeeded = state.intents.filter(
					(row) => row.status === PaymentIntentStatus.SUCCEEDED,
				);
				const processingRefunds = state.refunds.filter(
					(row) =>
						row.status === RefundStatus.PROCESSING && !row.provider_reference,
				);

				const menu: Array<[string, number, () => Promise<void>]> = [
					["create", drafts.length + open.length < 6 ? 3 : 0.5, createDraft],
				];
				for (const draft of drafts) {
					menu.push(["line", 2, () => addLine(draft.id)]);
					menu.push([
						"finalize",
						1.5,
						invoiceAction(finalizeInvoiceRoute, draft.id),
					]);
				}
				for (const invoice of open) {
					menu.push(["pay", 2, () => pay(invoice.id)]);
					menu.push([
						"uncollectible",
						0.2,
						invoiceAction(markUncollectibleRoute, invoice.id),
					]);
				}
				for (const invoice of [...drafts, ...open]) {
					menu.push(["void", 0.3, invoiceAction(voidInvoiceRoute, invoice.id)]);
				}
				for (const intent of inFlight) {
					menu.push(["callback", 4, () => callback(intent)]);
				}
				for (const { intent } of usedEvents.values()) {
					menu.push(["callback", 0.3, () => callback(intent)]);
				}
				for (const intent of succeeded) {
					const consumed = state.refunds
						.filter(
							(row) =>
								row.payment_intent_id === intent.id &&
								CONSUMING_REFUND_STATUSES.includes(row.status),
						)
						.reduce((sum, row) => sum + row.amount, 0);
					menu.push(["refund", 0.6, () => refund(intent, consumed)]);
				}
				for (const pending of processingRefunds) {
					menu.push(["settle_refund", 2, () => settleRefund(pending.id)]);
				}
				menu.push(["sweep", 1, sweep]);

				const totalWeight = menu.reduce((sum, [, weight]) => sum + weight, 0);
				const operations: Operation[] = [];
				const width = 1 + Math.floor(random() * 4);
				for (let slot = 0; slot < width; slot += 1) {
					let roll = random() * totalWeight;
					const chosen =
						menu.find(([, weight]) => {
							roll -= weight;
							return roll < 0;
						}) ?? menu[menu.length - 1]!;
					operations.push([chosen[0], chosen[2]]);
				}

				return operations;
			};

			const runWave = async (
				wave: number | string,
				operations: Operation[],
			) => {
				const outcomes = await Promise.allSettled(
					operations.map(([, run]) => run()),
				);
				const crashed = outcomes.flatMap((outcome, index) =>
					outcome.status === "rejected"
						? [`${operations[index]![0]}: ${String(outcome.reason)}`]
						: [],
				);
				expect({ wave, crashed }).toEqual({ wave, crashed: [] });

				const after = await readState();
				assertInvariants(
					{
						ledgerLegs: after.ledgerLegs,
						paymentIntents: after.intents,
						invoices: after.invoices.map((row) => ({
							id: row.id,
							subtotal: row.subtotal,
							tax: row.tax,
							discount: row.discount,
							total: row.total,
							amountPaid: row.amount_paid,
							amountDue: row.amount_due,
							status: row.status,
						})),
					},
					[conservation, integerMoney, invoiceArithmetic, taxLiability],
				);

				const problems: string[] = [];
				for (const invoice of after.invoices) {
					const previous = statusHistory.get(invoice.id) ?? "DRAFT";
					if (!ALLOWED_INVOICE_MOVES.get(previous)?.includes(invoice.status)) {
						problems.push(
							`${invoice.id} moved ${previous} -> ${invoice.status}`,
						);
					}
					statusHistory.set(invoice.id, invoice.status);
					if (invoice.status === InvoiceStatus.PAID && invoice.total > 0) {
						const settledBy = after.intents.find(
							(row) => row.id === invoice.payment_intent_id,
						);
						if (
							settledBy?.status !== PaymentIntentStatus.SUCCEEDED ||
							settledBy.amount !== invoice.total
						) {
							problems.push(`${invoice.id} PAID without a matching payment`);
						}
					}
				}
				for (const intent of [...state.intents, ...after.intents]) {
					if (
						!intent.invoice_id ||
						intent.status !== PaymentIntentStatus.SUCCEEDED
					)
						continue;
					const invoice = after.invoices.find(
						(row) => row.id === intent.invoice_id,
					);
					const applied =
						invoice?.status === InvoiceStatus.PAID &&
						invoice.payment_intent_id === intent.id;
					const autoRefunded = after.refunds.some(
						(row) =>
							row.idempotency_key === `auto_refund_${intent.id}` &&
							row.amount === intent.amount,
					);
					if (applied === autoRefunded) {
						problems.push(
							`${intent.id} captured ${intent.amount}: applied=${applied} auto_refunded=${autoRefunded} invoice=${invoice?.status}`,
						);
					}
				}
				for (const intent of after.intents) {
					const consumed = after.refunds
						.filter(
							(row) =>
								row.payment_intent_id === intent.id &&
								CONSUMING_REFUND_STATUSES.includes(row.status),
						)
						.reduce((sum, row) => sum + row.amount, 0);
					if (consumed > intent.amount) {
						problems.push(
							`${intent.id} refunds ${consumed} exceed ${intent.amount}`,
						);
					}
				}
				expect({
					wave,
					operations: operations.map(([name]) => name),
					problems,
				}).toEqual({
					wave,
					operations: operations.map(([name]) => name),
					problems: [],
				});
				state = after;
			};

			for (let wave = 0; wave < RANDOM_WAVES; wave += 1) {
				vi.setSystemTime(
					new Date(Date.now() + Math.floor(random() * 4) * HOUR_MS),
				);
				await runWave(wave, randomWave());
			}

			const priorInvoices = new Set(state.invoices.map(({ id }) => id));
			await runWave(
				"create",
				Array.from({ length: 9 }, () => ["create", createDraft]),
			);
			const freshIds = state.invoices
				.filter(({ id }) => !priorInvoices.has(id))
				.map(({ id }) => id);
			expect(freshIds).toHaveLength(9);
			const charge = { amount: 10_000, currency: Currency.KES };
			const billable = freshIds.slice(0, 8);
			await runWave(
				"line",
				billable.map((id) => [
					"line",
					() => addLine(id, { quantity: 1, unit_amount: charge.amount }),
				]),
			);
			await runWave(
				"finalize",
				billable.map((id) => [
					"finalize",
					invoiceAction(finalizeInvoiceRoute, id),
				]),
			);
			const payments = new Set(billable.slice(0, 6));
			await runWave("pay", [
				...Array.from(payments, (id): Operation => ["pay", () => pay(id)]),
				["void", invoiceAction(voidInvoiceRoute, billable[6]!)],
				["uncollectible", invoiceAction(markUncollectibleRoute, billable[7]!)],
			]);
			const intents = state.intents.filter(
				(intent) => intent.invoice_id && payments.has(intent.invoice_id),
			);
			expect(intents).toHaveLength(6);
			await runWave(
				"callback",
				intents.map((intent) => ["callback", () => callback(intent, "ok")]),
			);
			const refundable = intents.slice(0, 3);
			await runWave(
				"refund",
				refundable.map((intent) => ["refund", () => refund(intent, 0, "full")]),
			);
			const refunds = state.refunds.filter((row) =>
				refundable.some((intent) => intent.id === row.payment_intent_id),
			);
			expect(refunds).toHaveLength(3);
			await runWave("settle_refund", [
				...refunds.map(({ id }): Operation => [
					"settle_refund",
					() => settleRefund(id, "succeeded"),
				]),
				["sweep", sweep],
			]);

			const invoiceById = new Map(
				state.invoices.map((invoice) => [invoice.id, invoice]),
			);
			for (const id of payments) {
				const invoice = invoiceById.get(id);
				expect(invoice).toMatchObject({
					status: InvoiceStatus.PAID,
					currency: charge.currency,
					amount_paid: charge.amount,
				});
				expect(
					state.intents.find((row) => row.id === invoice?.payment_intent_id),
				).toMatchObject({
					...charge,
					invoice_id: id,
					status: PaymentIntentStatus.SUCCEEDED,
				});
			}
			expect(invoiceById.get(freshIds[6]!)?.status).toBe("VOID");
			expect(invoiceById.get(freshIds[7]!)?.status).toBe("UNCOLLECTIBLE");
			expect(invoiceById.get(freshIds[8]!)?.status).toBe("DRAFT");
			for (const { id } of refunds)
				expect(state.refunds.find((row) => row.id === id)).toMatchObject({
					...charge,
					status: RefundStatus.SUCCEEDED,
				});
		});
	},
);
