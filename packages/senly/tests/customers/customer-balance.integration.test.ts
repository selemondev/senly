import { CollectionMethod, Currency } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCustomerBalanceTransaction } from "@/core/api/routes/customer-balance-transactions/index";
import { deleteCustomer } from "@/core/api/routes/customers/index";
import { applyInvoiceBalance } from "@/core/api/routes/invoices/index";
import { debitBalance } from "@/core/customer-balance";
import type { ApiErrorEnvelope } from "@/core/errors";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: every limiter lets the request through; the routes under test only call them as middleware.
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

interface BalanceTransactionBody {
	id: string;
	object: string;
	customer_id: string;
	amount: number;
	ending_balance: number;
	type: string;
	description: string | null;
}

interface InvoiceBody {
	id: string;
	status: string;
	amount_paid: number;
	amount_due: number;
	balance_applied: number;
}

interface CustomerDeleteBody {
	id: string;
	object: string;
	deleted: boolean;
}

interface Answer<Success> {
	status: number;
	success: Success | null;
	error: ApiErrorEnvelope["error"] | null;
}

const stripId = (id: string): string => id.slice(id.indexOf("_") + 1);

describe.skipIf(skip !== null)(
	"Customer balance grants, debits, applications and deletes (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			// SAFETY: the balance, invoice and customer routes read only these context fields.
			context = {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "customer-balance-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		}, 60_000);

		const answer = async <Success>(
			run: Promise<unknown>,
		): Promise<Answer<Success>> => {
			let response: Response;
			try {
				// SAFETY: the endpoints are called with asResponse, so they resolve to a Response.
				response = (await run) as Response;
			} catch (thrown) {
				const refused = errorResponse(thrown, "req_customer_balance");
				return {
					status: refused.status,
					success: null,
					error: refused.body.error,
				};
			}
			// SAFETY: a successful route answers the JSON resource its schema documents.
			const success = (await response.json()) as Success;
			return { status: response.status, success, error: null };
		};

		const request = (method: string, key?: string): Request =>
			new Request("https://merchant.example.com", {
				method,
				headers: key ? { "idempotency-key": key } : {},
			});

		// SAFETY: better-call endpoints are callable with their input object.
		const adjustEndpoint = createCustomerBalanceTransaction(
			rateLimiters,
		) as unknown as DirectEndpoint;
		// SAFETY: better-call endpoints are callable with their input object.
		const applyEndpoint = applyInvoiceBalance(
			rateLimiters,
		) as unknown as DirectEndpoint;
		// SAFETY: better-call endpoints are callable with their input object.
		const deleteEndpoint = deleteCustomer(
			rateLimiters,
		) as unknown as DirectEndpoint;

		const adjust = (
			customerId: string,
			amount: number,
			key: string,
			currency: Currency = Currency.KES,
		) =>
			answer<BalanceTransactionBody>(
				adjustEndpoint({
					params: { id: customerId },
					body: {
						amount,
						currency,
						description: "Support adjustment",
					},
					request: request("POST", key),
					context,
					asResponse: true,
				}),
			);

		const applyBalance = (invoiceId: string) =>
			answer<InvoiceBody>(
				applyEndpoint({
					params: { id: invoiceId },
					request: request("POST"),
					context,
					asResponse: true,
				}),
			);

		const remove = (customerId: string) =>
			answer<CustomerDeleteBody>(
				deleteEndpoint({
					params: { id: customerId },
					request: request("DELETE"),
					context,
					asResponse: true,
				}),
			);

		const seedCustomer = async (grant?: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `balance-${seq}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			if (grant) {
				const granted = await adjust(customer.id, grant, `seed-grant-${seq}`);
				expect(granted.status).toBe(201);
			}
			return customer;
		};

		const seedOpenInvoice = async (customerId: string, total: number) => {
			seq += 1;
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       vat_basis = 'cash', number = $3, finalized_at = now(), updated_at = now()
				 where id = $2`,
				[total, stripId(invoice.id), `BAL-${String(seq).padStart(6, "0")}`],
			);
			return invoice;
		};

		const seedIntent = async (
			customerId: string,
			invoiceId: string,
			amount: number,
			status: string,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254700000001",
				customer_id: stripId(customerId),
				provider: "DARAJA",
				invoice_id: stripId(invoiceId),
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[stripId(intent.id), status],
			);
			return intent;
		};

		const customerState = async (customerId: string) => {
			const { rows } = await kit.pool.query<{
				balance: number;
				deleted: boolean;
				ledger_sum: number;
				transactions: number;
				debits: number;
			}>(
				`select coalesce((select balance from customer_balances where customer_id = c.id and currency = 'KES'), 0)::int as balance, c.deleted,
				        coalesce(sum(t.amount), 0)::int as ledger_sum,
				        count(t.id)::int as transactions,
				        count(t.id) filter (where t.amount < 0)::int as debits
				   from customers c
				   left join customer_balance_transactions t on t.customer_id = c.id
				  where c.id = $1
				  group by c.id`,
				[stripId(customerId)],
			);
			return rows[0]!;
		};

		const invoiceState = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				amount_paid: number;
				amount_due: number;
			}>(
				"select status, amount_paid::int, amount_due::int from invoices where id = $1",
				[stripId(invoiceId)],
			);
			return rows[0]!;
		};

		describe("grants, debits and repeated keys", () => {
			test("a grant of 50000 ends at 50000 and a debit of 60000 is refused with the balance in context", async () => {
				const customer = await seedCustomer();

				const granted = await adjust(customer.id, 50_000, "grant-1");
				const debit = await adjust(customer.id, -60_000, "debit-1");

				expect(granted.status).toBe(201);
				expect(granted.success).toMatchObject({
					object: "customer_balance_transaction",
					customer_id: customer.id,
					amount: 50_000,
					ending_balance: 50_000,
					type: "ADJUSTMENT",
				});
				expect(debit.status).toBe(409);
				expect(debit.error).toMatchObject({
					code: "CUSTOMER_BALANCE_INSUFFICIENT",
					context: { balance: 50_000 },
				});
				expect(await customerState(customer.id)).toMatchObject({
					balance: 50_000,
					ledger_sum: 50_000,
					transactions: 1,
				});
			}, 60_000);

			test("a debit equal to the balance succeeds and one more minor unit is refused", async () => {
				const customer = await seedCustomer(50_000);

				const exact = await adjust(customer.id, -50_000, "debit-exact");
				const over = await adjust(customer.id, -1, "debit-over");

				expect(exact.status).toBe(201);
				expect(exact.success).toMatchObject({
					amount: -50_000,
					ending_balance: 0,
				});
				expect(over.status).toBe(409);
				expect(over.error).toMatchObject({
					code: "CUSTOMER_BALANCE_INSUFFICIENT",
					context: { balance: 0 },
				});
				expect(await customerState(customer.id)).toMatchObject({
					balance: 0,
					ledger_sum: 0,
					transactions: 2,
				});
			}, 60_000);

			test("a repeated debit key returns the first transaction and takes the money once", async () => {
				const customer = await seedCustomer(50_000);

				const first = await adjust(customer.id, -20_000, "debit-repeat");
				const second = await adjust(customer.id, -20_000, "debit-repeat");

				expect(first.status).toBe(201);
				expect(second.status).toBe(201);
				expect(second.success).toEqual(first.success);
				expect(first.success).toMatchObject({
					amount: -20_000,
					ending_balance: 30_000,
				});
				expect(await customerState(customer.id)).toMatchObject({
					balance: 30_000,
					ledger_sum: 30_000,
					transactions: 2,
				});
			}, 60_000);

			test("a repeated grant key returns the first transaction and credits once", async () => {
				const customer = await seedCustomer();

				const first = await adjust(customer.id, 50_000, "grant-repeat");
				const second = await adjust(customer.id, 50_000, "grant-repeat");

				expect(second.status).toBe(201);
				expect(second.success).toEqual(first.success);
				expect(await customerState(customer.id)).toMatchObject({
					balance: 50_000,
					transactions: 1,
				});
			}, 60_000);

			test("a debit key reused with a different amount is refused and takes nothing", async () => {
				const customer = await seedCustomer(50_000);
				await adjust(customer.id, -20_000, "debit-reuse");

				const reused = await adjust(customer.id, -10_000, "debit-reuse");

				expect(reused.status).toBe(422);
				expect(reused.error?.code).toBe("IDEMPOTENCY_KEY_REUSE");
				expect(await customerState(customer.id)).toMatchObject({
					balance: 30_000,
					transactions: 2,
				});
			}, 60_000);

			test("debitBalance called twice with one key returns the first movement and debits once", async () => {
				const customer = await seedCustomer(50_000);
				const writer = { apiVersion: DEFAULT_VERSION, requestId: "req_debit" };
				const input = {
					customerId: stripId(customer.id),
					type: "ADJUSTMENT" as const,
					amount: 20_000,
					currency: "KES" as const,
					idempotencyKey: "core-debit-repeat",
				};

				const first = await debitBalance(
					kit.internalAdapter,
					kit.adapter,
					input,
					writer,
				);
				const second = await debitBalance(
					kit.internalAdapter,
					kit.adapter,
					input,
					writer,
				);

				expect(first.created).toBe(true);
				expect(second.created).toBe(false);
				expect(second.transaction.id).toBe(first.transaction.id);
				expect(await customerState(customer.id)).toMatchObject({
					balance: 30_000,
					transactions: 2,
				});
			}, 60_000);
		});

		describe("applying the balance to an invoice", () => {
			test.each(["PROCESSING", "REQUIRES_ACTION"])(
				"an invoice with a %s payment intent refuses the balance with the intent id",
				async (status) => {
					const customer = await seedCustomer(50_000);
					const invoice = await seedOpenInvoice(customer.id, 80_000);
					const intent = await seedIntent(
						customer.id,
						invoice.id,
						80_000,
						status,
					);

					const applied = await applyBalance(invoice.id);

					expect(applied.status).toBe(409);
					expect(applied.error).toMatchObject({
						code: "INVOICE_PAYMENT_IN_PROGRESS",
						context: { payment_intent_id: intent.id },
					});
					expect(await customerState(customer.id)).toMatchObject({
						balance: 50_000,
						transactions: 1,
					});
					expect(await invoiceState(invoice.id)).toEqual({
						status: "OPEN",
						amount_paid: 0,
						amount_due: 80_000,
					});
				},
				60_000,
			);

			test("the same invoice takes the balance once its payment intent has ended", async () => {
				const customer = await seedCustomer(50_000);
				const invoice = await seedOpenInvoice(customer.id, 80_000);
				const intent = await seedIntent(
					customer.id,
					invoice.id,
					80_000,
					"PROCESSING",
				);
				expect((await applyBalance(invoice.id)).status).toBe(409);

				await kit.pool.query(
					"update payment_intents set status = 'FAILED' where id = $1",
					[stripId(intent.id)],
				);
				const applied = await applyBalance(invoice.id);

				expect(applied.status).toBe(200);
				expect(applied.success).toMatchObject({
					amount_paid: 50_000,
					amount_due: 30_000,
					balance_applied: 50_000,
				});
				expect(await customerState(customer.id)).toMatchObject({
					balance: 0,
					transactions: 2,
				});
			}, 60_000);
		});

		describe("deleting a customer", () => {
			test("a customer holding a balance cannot be deleted until a debit takes it to 0", async () => {
				const customer = await seedCustomer(50_000);

				const refused = await remove(customer.id);

				expect(refused.status).toBe(409);
				expect(refused.error).toMatchObject({
					code: "CUSTOMER_HAS_BALANCE",
					context: {
						balances: [{ amount: 50_000, currency: "KES" }],
						in_flight_refunds: [],
						in_flight_payouts: [],
					},
				});
				expect(await customerState(customer.id)).toMatchObject({
					deleted: false,
					balance: 50_000,
				});

				const debit = await adjust(customer.id, -50_000, "drain-before-delete");
				expect(debit.status).toBe(201);
				const deleted = await remove(customer.id);

				expect(deleted.status).toBe(200);
				expect(deleted.success).toEqual({
					id: customer.id,
					object: "customer",
					deleted: true,
				});
				expect(await customerState(customer.id)).toMatchObject({
					deleted: true,
					balance: 0,
				});
			}, 60_000);

			test("a customer holding KES and USD is refused with each currency listed apart", async () => {
				const customer = await seedCustomer(150_000);
				const usd = await adjust(
					customer.id,
					1_000,
					`seed-usd-${customer.id}`,
					Currency.USD,
				);
				expect(usd.status).toBe(201);

				const refused = await remove(customer.id);

				expect(refused.status).toBe(409);
				expect(refused.error).toMatchObject({
					code: "CUSTOMER_HAS_BALANCE",
					message: expect.stringContaining("KES 150000, USD 1000"),
					context: {
						balances: [
							{ amount: 150_000, currency: "KES" },
							{ amount: 1_000, currency: "USD" },
						],
					},
				});
			}, 60_000);
		});

		describe("simultaneous debits", () => {
			test("two debits of 30000 with different keys against 50000 end with one success and one refusal", async () => {
				for (let round = 0; round < 15; round += 1) {
					const customer = await seedCustomer(50_000);

					const answers = await Promise.all([
						adjust(customer.id, -30_000, `race-${round}-a`),
						adjust(customer.id, -30_000, `race-${round}-b`),
					]);

					const succeeded = answers.filter((a) => a.status === 201);
					const refused = answers.filter((a) => a.status === 409);
					expect(succeeded).toHaveLength(1);
					expect(refused).toHaveLength(1);
					expect(succeeded[0]?.success).toMatchObject({
						amount: -30_000,
						ending_balance: 20_000,
					});
					expect(refused[0]?.error).toMatchObject({
						code: "CUSTOMER_BALANCE_INSUFFICIENT",
						context: { balance: 20_000 },
					});
					expect(await customerState(customer.id)).toMatchObject({
						balance: 20_000,
						ledger_sum: 20_000,
						transactions: 2,
						debits: 1,
					});
				}
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			}, 120_000);

			test("twelve debits of 30000 against 50000 take 30000 once and refuse the other eleven", async () => {
				const customer = await seedCustomer(50_000);

				const answers = await Promise.all(
					Array.from({ length: 12 }, (_, index) =>
						adjust(customer.id, -30_000, `burst-${index}`),
					),
				);

				const statuses = answers.map((a) => a.status).sort((a, b) => a - b);
				expect(statuses).toEqual([
					201,
					...Array.from({ length: 11 }, () => 409),
				]);
				for (const refused of answers) {
					if (refused.status === 409) {
						expect(refused.error?.code).toBe("CUSTOMER_BALANCE_INSUFFICIENT");
					}
				}
				expect(await customerState(customer.id)).toMatchObject({
					balance: 20_000,
					ledger_sum: 20_000,
					debits: 1,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			}, 120_000);

			test("five debits of 10000 against 50000 all succeed and leave 0 with no lost update", async () => {
				const customer = await seedCustomer(50_000);

				const answers = await Promise.all(
					Array.from({ length: 5 }, (_, index) =>
						adjust(customer.id, -10_000, `drain-${index}`),
					),
				);

				expect(answers.map((a) => a.status)).toEqual([201, 201, 201, 201, 201]);
				const endings = answers
					.map((a) => a.success?.ending_balance)
					.sort((a, b) => (a ?? 0) - (b ?? 0));
				expect(endings).toEqual([0, 10_000, 20_000, 30_000, 40_000]);
				expect(await customerState(customer.id)).toMatchObject({
					balance: 0,
					ledger_sum: 0,
					debits: 5,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			}, 120_000);

			test("a debit of 30000 and an application of the balance to a 40000 invoice never spend more than 50000", async () => {
				for (let round = 0; round < 12; round += 1) {
					const customer = await seedCustomer(50_000);
					const invoice = await seedOpenInvoice(customer.id, 40_000);
					const debit = () => adjust(customer.id, -30_000, `mixed-${round}`);
					const apply = () => applyBalance(invoice.id);

					const started =
						round % 2 === 0
							? { debited: debit(), applied: apply() }
							: { applied: apply(), debited: debit() };
					const debited = await started.debited;
					const applied = await started.applied;

					expect(applied.status).toBe(200);
					const customerAfter = await customerState(customer.id);
					const invoiceAfter = await invoiceState(invoice.id);
					const debitedAmount = debited.status === 201 ? 30_000 : 0;
					expect(customerAfter.balance).toBeGreaterThanOrEqual(0);
					expect(
						customerAfter.balance + debitedAmount + invoiceAfter.amount_paid,
					).toBe(50_000);
					expect(customerAfter.ledger_sum).toBe(customerAfter.balance);
					if (debited.status === 201) {
						expect({
							balance: customerAfter.balance,
							amount_paid: invoiceAfter.amount_paid,
						}).toEqual({ balance: 0, amount_paid: 20_000 });
					} else {
						expect(debited.error).toMatchObject({
							code: "CUSTOMER_BALANCE_INSUFFICIENT",
							context: { balance: 10_000 },
						});
						expect({
							balance: customerAfter.balance,
							amount_paid: invoiceAfter.amount_paid,
						}).toEqual({ balance: 10_000, amount_paid: 40_000 });
					}
				}
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			}, 120_000);
		});
	},
);
