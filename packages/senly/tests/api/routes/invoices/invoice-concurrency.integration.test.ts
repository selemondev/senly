import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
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
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { paymentRegistry } from "@/core/payments/registry";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"one invoice under concurrent requests (real PostgreSQL)",
	{ timeout: 120_000 },
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let pushes: string[];

		beforeAll(async () => {
			kit = await createTestDatabase();
			const queue = { add: async () => ({ id: randomUUID() }) };
			context = {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: queue,
					invoice: queue,
					subscription: queue,
					email: queue,
				} as unknown as InternalQueues,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "invoice-concurrency",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
			vi.spyOn(paymentRegistry, "assertSupports").mockReturnValue({
				initiate: async (_deps: unknown, intent: { id: string }) => {
					pushes.push(stripPrefix(intent.id));
				},
			} as never);
		}, 120_000);

		afterAll(async () => {
			vi.restoreAllMocks();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			pushes = [];
		});

		const post = async (
			endpoint: unknown,
			id: string,
			body: Record<string, unknown> = {},
		): Promise<"ok" | string> => {
			try {
				await (endpoint as DirectEndpoint)({
					method: "POST",
					params: { id: addPrefix("invoices", id) },
					body,
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				});
				return "ok";
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (cause instanceof ApiError && Number(cause.statusCode) < 500) {
					return cause.errorCode;
				}
				throw cause;
			}
		};

		const seedCustomer = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `concurrency-${randomUUID()}@example.com`,
				first_name: "Mwangi",
				phone_number: "+254711000111",
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				phone_number: "+254711000111",
				provider: PaymentProviders.DARAJA,
			} as never);
			return { customerId: customer.id, methodId: method.id };
		};

		const seedDraft = async (customerId: string) => {
			const draft = await kit.internalAdapter.createInvoice({
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: 30_000,
				currency: Currency.KES,
			});
			return stripPrefix(draft.id);
		};

		test("forty concurrent finalizes open the invoice once and emit one finalized event", async () => {
			const { customerId } = await seedCustomer();
			const invoiceId = await seedDraft(customerId);

			const outcomes = await Promise.all(
				Array.from({ length: 40 }, () =>
					post(finalizeInvoice(rateLimiters), invoiceId),
				),
			);

			expect(outcomes.filter((outcome) => outcome === "ok")).toHaveLength(1);
			const { rows } = await kit.pool.query<{ n: string }>(
				"select count(*)::text as n from events where object_id = $1 and type = 'invoice.finalized'",
				[invoiceId],
			);
			expect(rows[0]?.n).toBe("1");
		});

		test.each([InvoiceStatus.VOID, InvoiceStatus.UNCOLLECTIBLE])(
			"an intent opened before its invoice became %s is not confirmed afterwards",
			async (closedStatus) => {
				const { customerId } = await seedCustomer();
				const invoiceId = await seedDraft(customerId);
				expect(await post(finalizeInvoice(rateLimiters), invoiceId)).toBe("ok");
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 30_000,
					currency: Currency.KES,
					phone_number: "+254711000111",
					customer_id: customerId,
					provider: PaymentProviders.DARAJA,
					invoice_id: invoiceId,
				});
				await kit.pool.query("update invoices set status = $2 where id = $1", [
					invoiceId,
					closedStatus,
				]);

				const confirmed = await kit.internalAdapter.confirmPaymentIntent(
					intent.id,
				);

				expect(confirmed).toBeNull();
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from payment_intents where id = $1",
					[stripPrefix(intent.id)],
				);
				expect(rows[0]?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			},
		);

		test("pay racing void and mark-uncollectible never pushes an STK prompt for a closed invoice", async () => {
			const { customerId, methodId } = await seedCustomer();
			const races = [];
			for (let round = 0; round < 12; round += 1) {
				const invoiceId = await seedDraft(customerId);
				expect(await post(finalizeInvoice(rateLimiters), invoiceId)).toBe("ok");
				races.push(
					Promise.all([
						post(payInvoice(rateLimiters), invoiceId, {
							payment_method_id: methodId,
						}),
						post(payInvoice(rateLimiters), invoiceId, {
							payment_method_id: methodId,
						}),
						post(
							round % 2 === 0
								? voidInvoice(rateLimiters)
								: markUncollectible(rateLimiters),
							invoiceId,
						),
					]),
				);
			}
			await Promise.all(races);

			const { rows } = await kit.pool.query<{
				intent: string;
				intent_status: string;
				invoice_status: string;
			}>(
				`select p.id as intent, p.status as intent_status, i.status as invoice_status
				   from payment_intents p join invoices i on i.id = p.invoice_id`,
			);
			const pushedForClosed = rows.filter(
				(row) =>
					pushes.includes(row.intent) &&
					row.invoice_status !== InvoiceStatus.OPEN,
			);
			expect(pushedForClosed).toEqual([]);
			const live = rows.filter(
				(row) => row.intent_status === PaymentIntentStatus.PROCESSING,
			);
			expect(new Set(live.map((row) => row.intent)).size).toBe(live.length);
		});
	},
);
