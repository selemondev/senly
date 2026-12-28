import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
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
	updateInvoice,
	voidInvoice,
} from "@/core/api/routes/invoices/index";
import { getCurrentDBAdapterAsyncLocalStorage } from "@/core/context/transaction";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { JsonObject } from "@/test-support/test-clock-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type InvoiceEndpoint =
	| ReturnType<typeof finalizeInvoice>
	| ReturnType<typeof markUncollectible>
	| ReturnType<typeof payInvoice>
	| ReturnType<typeof updateInvoice>
	| ReturnType<typeof voidInvoice>;

describe.skipIf(skip !== null)(
	"one invoice under concurrent requests (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let pushes: string[];

		beforeAll(async () => {
			kit = await createTestDatabase(DEFAULT_VERSION, () => paymentRegistry);
			const queue = { add: async () => ({ id: randomUUID() }) };
			const paymentQueue = {
				add: async (_name: string, job: PaymentJobData) => {
					if (job.type === "attempt_send") {
						if (!job.data.payment_intent_id)
							throw new Error("Missing payment intent on invoice prompt");
						pushes.push(stripPrefix(job.data.payment_intent_id));
					}
					return { id: randomUUID() };
				},
			};
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: {
						consumeAll: async (limits) =>
							limits.map(() => ({ admitted: true, reset: 0 })),
					},
				},
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "test-instance-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: paymentQueue,
					invoice: queue,
					subscription: queue,
					email: queue,
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "invoice-concurrency",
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

		beforeEach(async () => {
			await kit.reset();
			pushes = [];
		});

		const post = async (
			endpoint: InvoiceEndpoint,
			id: string,
			body: JsonObject = {},
			requestContext: PaymentContext = context,
		): Promise<"ok" | string> => {
			try {
				// SAFETY: better-call endpoints accept direct-call input objects in integration tests.
				const direct = endpoint as DirectEndpoint;
				await direct({
					method: "POST",
					params: { id: addPrefix("invoices", id) },
					body,
					context: requestContext,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": crypto.randomUUID() },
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
				payer: { type: "phone", value: "+254711000111" },
				provider: "daraja",
			});
			return { customerId: customer.id, methodId: method.id };
		};

		const seedDraft = async (customerId: string) => {
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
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

		const withAdapter = (
			overrides: Partial<PaymentContext["internalAdapter"]>,
		): PaymentContext => ({
			...context,
			internalAdapter: { ...kit.internalAdapter, ...overrides },
		});

		const invoiceRow = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				collection_method: string;
				due_date: Date | null;
				description: string | null;
			}>(
				"select status, collection_method, due_date, description from invoices where id = $1",
				[invoiceId],
			);
			return rows[0]!;
		};

		test("an update that read DRAFT before a finalize committed returns 409 and leaves the open invoice unchanged", async () => {
			const { customerId } = await seedCustomer();
			const invoiceId = await seedDraft(customerId);
			let finalized = false;
			const racing = withAdapter({
				findInvoiceById: async (id) => {
					const invoice = await kit.internalAdapter.findInvoiceById(id);
					if (!finalized) {
						finalized = true;
						expect(await post(finalizeInvoice(rateLimiters), invoiceId)).toBe(
							"ok",
						);
					}
					return invoice;
				},
			});

			const outcome = await post(
				updateInvoice(rateLimiters),
				invoiceId,
				{
					collection_method: CollectionMethod.SEND_INVOICE,
					description: "rewritten after finalize",
				},
				racing,
			);

			const invoice = await invoiceRow(invoiceId);
			expect({
				outcome,
				status: invoice.status,
				collection_method: invoice.collection_method,
				hasDueDate: invoice.due_date !== null,
				description: invoice.description,
			}).toEqual({
				outcome: "INVOICE_NOT_DRAFT",
				status: InvoiceStatus.OPEN,
				collection_method: CollectionMethod.SEND_INVOICE,
				hasDueDate: true,
				description: null,
			});
			const { rows } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from events where object_id = $1 and type = 'invoice.updated'",
				[invoiceId],
			);
			expect(rows[0]!.n).toBe(0);
		});

		test("a line delete that starts while finalize holds the draft cannot leave an empty invoice PAID", async () => {
			const { customerId } = await seedCustomer();
			const invoiceId = await seedDraft(customerId);
			const [line] =
				await kit.internalAdapter.findInvoiceItemsByInvoice(invoiceId);
			const storage = await getCurrentDBAdapterAsyncLocalStorage();
			let deletion: Promise<string> | undefined;
			let deletionSettled = false;
			const racing = withAdapter({
				finalizeInvoice: async (id, data) => {
					deletion ??= storage
						.exit(async () => {
							try {
								await kit.internalAdapter.deleteInvoiceItem(
									stripPrefix(line!.id),
								);
								return "deleted";
							} catch (error) {
								return error instanceof Error ? error.message : String(error);
							}
						})
						.finally(() => {
							deletionSettled = true;
						});
					await vi.waitFor(
						async () => {
							if (deletionSettled) return;
							const { rows } = await kit.pool.query<{ n: number }>(
								"select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
							);
							expect(rows[0]!.n).toBeGreaterThan(0);
						},
						{ timeout: 5_000, interval: 20 },
					);
					return kit.internalAdapter.finalizeInvoice(id, data);
				},
			});

			const outcome = await post(
				finalizeInvoice(rateLimiters),
				invoiceId,
				{},
				racing,
			);
			const deleted = await deletion;

			const { rows } = await kit.pool.query<{
				status: string;
				lines: number;
				paid_events: number;
			}>(
				`select status,
				        (select count(*)::int from invoice_line_items where invoice_id = invoices.id) as lines,
				        (select count(*)::int from events where object_id = invoices.id::text and type = 'invoice.paid') as paid_events
				   from invoices where id = $1`,
				[invoiceId],
			);
			expect({ outcome, deleted, ...rows[0] }).toEqual({
				outcome: "ok",
				deleted: expect.stringContaining("can only be changed in DRAFT status"),
				status: InvoiceStatus.OPEN,
				lines: 1,
				paid_events: 0,
			});
		});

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

		test.each([InvoiceStatus.VOID, InvoiceStatus.PAID])(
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
					provider: "daraja",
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

		test("an auto-charge intent opened before its invoice became UNCOLLECTIBLE is not confirmed afterwards, while a manual payment still is", async () => {
			const { customerId } = await seedCustomer();
			const invoiceId = await seedDraft(customerId);
			expect(await post(finalizeInvoice(rateLimiters), invoiceId)).toBe("ok");
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 30_000,
				currency: Currency.KES,
				phone_number: "+254711000111",
				customer_id: customerId,
				provider: "daraja",
				invoice_id: invoiceId,
			});
			await kit.pool.query(
				"update invoices set status = $2, auto_advance = true, marked_uncollectible_at = now() where id = $1",
				[invoiceId, InvoiceStatus.UNCOLLECTIBLE],
			);
			const intentStatus = async () => {
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from payment_intents where id = $1",
					[stripPrefix(intent.id)],
				);
				return rows[0]?.status;
			};

			const autoCharged = await kit.internalAdapter.confirmPaymentIntent(
				intent.id,
				undefined,
				{ require_auto_advance: true },
			);
			expect(autoCharged).toBeNull();
			expect(await intentStatus()).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);

			const manual = await kit.internalAdapter.confirmPaymentIntent(intent.id);
			expect(manual).not.toBeNull();
			expect(await intentStatus()).toBe(PaymentIntentStatus.PROCESSING);
		});

		test("pay racing void and mark-uncollectible never pushes an STK prompt for a voided invoice", async () => {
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
					row.invoice_status === InvoiceStatus.VOID,
			);
			expect(pushedForClosed).toEqual([]);
			const live = rows.filter(
				(row) => row.intent_status === PaymentIntentStatus.PROCESSING,
			);
			expect(new Set(live.map((row) => row.intent)).size).toBe(live.length);
		});
	},
);
