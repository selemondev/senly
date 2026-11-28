import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import {
	recordUnverifiedC2BConfirmation,
	settleC2BConfirmationBody,
} from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { formatDarajaTimestamp } from "@/core/providers/daraja";
import type { C2BConfirmationMatchOptions } from "@/core/providers/daraja/process";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import type {
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { confirmedBy } from "@/test-support/settle-check";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"Incoming receipt fixed matching order (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			stubDarajaCollectEnv();
			// SAFETY: the C2B settle and receipt paths read only these PaymentContext fields; ioRedisAdapter takes an ioredis client.
			context = {
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: raw as never,
						keyPrefix: `match-order-${Date.now()}:`,
					}),
				},
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "match-order-test-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				paymentRegistry: createTestPaymentRegistry(),
				plugins: [],
				pluginEvents: {},
				requestId: "req_match_order",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as never;
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await raw.flushdb();
		});

		const seedCustomer = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `match-${Date.now()}-${seq}@example.com`,
				first_name: "Amina",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			return {
				id: customer.id,
				rawId: stripPrefix(customer.id),
				reference: customer.account_reference!,
				phone: customer.phone_number!,
			};
		};

		const seedOpenInvoice = async (amount: number, numberPrefix = "INV") => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			const number = `${numberPrefix}-${String(seq).padStart(6, "0")}`;
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       vat_basis = 'cash', number = $3, finalized_at = now(), updated_at = now()
				 where id = $2`,
				[amount, stripPrefix(invoice.id), number],
			);
			return {
				id: invoice.id,
				rawId: stripPrefix(invoice.id),
				number,
				customer,
			};
		};

		const seedIntentWithAttempt = async (input: {
			invoice: Awaited<ReturnType<typeof seedOpenInvoice>>;
			amount: number;
			flow: "PUSH_PROMPT" | "PAYER_TRANSFER";
			providerReference?: string;
			intentStatus?: PaymentIntentStatus;
			attemptStatus?: "STARTED" | "PENDING" | "SUCCEEDED";
			receiptNumber?: string;
		}) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: input.amount,
				currency: Currency.KES,
				phone_number: input.invoice.customer.phone,
				customer_id: input.invoice.customer.id,
				provider: "DARAJA",
				invoice_id: input.invoice.id,
			});
			const status = input.intentStatus ?? PaymentIntentStatus.PROCESSING;
			const providerMetadata = new Map<string, string>();
			if (input.providerReference) {
				providerMetadata.set("checkout_request_id", input.providerReference);
			}
			if (input.receiptNumber) {
				providerMetadata.set("provider_receipt_number", input.receiptNumber);
			}
			await kit.pool.query(
				`update payment_intents
				   set status = $2,
				       completed_at = $3,
				       updated_at = now()
				 where id = $1`,
				[
					stripPrefix(intent.id),
					status,
					status === PaymentIntentStatus.SUCCEEDED ? new Date() : null,
				],
			);
			await kit.pool.query(
				`update invoices set payment_intent_id = $2 where id = $1`,
				[input.invoice.rawId, stripPrefix(intent.id)],
			);
			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				account: "600000",
				flow: input.flow,
				status: input.attemptStatus ?? "PENDING",
				reference: intent.id,
				provider_reference: input.providerReference ?? null,
				payer_type: "phone",
				payer_identifier: input.invoice.customer.phone,
				amount: input.amount,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(input.amount),
				raw: Object.fromEntries(providerMetadata),
			});
			return { intent, attempt };
		};

		const c2bBody = (input: {
			transId: string;
			billRef: string;
			amountShillings: string;
			invoiceNumber?: string;
		}): C2BCallbackBody => ({
			TransactionType: "Pay Bill",
			TransID: input.transId,
			TransTime: formatDarajaTimestamp(Date.now()),
			TransAmount: input.amountShillings,
			BusinessShortCode: "600000",
			BillRefNumber: input.billRef,
			InvoiceNumber: input.invoiceNumber ?? "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254700000001",
			FirstName: "Amina",
			MiddleName: "",
			LastName: "",
		});

		const settle = (
			body: C2BCallbackBody,
			matchOptions?: Omit<
				C2BConfirmationMatchOptions,
				"holdForVerification" | "confirmedPayerMsisdn"
			>,
		) =>
			// SAFETY: settleC2BConfirmationBody reads only ctx.context and ctx.body from the endpoint context.
			settleC2BConfirmationBody(
				{ context, body } as never,
				body,
				confirmedBy("transaction_status"),
				undefined,
				matchOptions,
			);

		const invoiceRow = async (rawId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				amount_paid: number;
				amount_due: number;
			}>(
				"select status, amount_paid::int, amount_due::int from invoices where id = $1",
				[rawId],
			);
			return rows[0]!;
		};

		const receiptRow = async (transId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				matched_invoice_id: string | null;
				payment_intent_id: string | null;
				raw_payload: PaymentReceiptRecord["raw_payload"];
			}>(
				"select status, matched_invoice_id, payment_intent_id, raw_payload from payment_receipts where provider_transaction_id = $1",
				[transId],
			);
			return rows[0]!;
		};

		const attemptRow = async (attemptId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				receipt_id: string | null;
			}>("select status, receipt_id from payment_attempts where id = $1", [
				stripPrefix(attemptId),
			]);
			return rows[0]!;
		};

		const customerBalance = async (rawCustomerId: string) => {
			const { rows } = await kit.pool.query<{ balance: number }>(
				"select coalesce((select balance from customer_balances where customer_id = $1 and currency = 'KES'), 0)::int as balance",
				[rawCustomerId],
			);
			return rows[0]!.balance;
		};

		const settlementCounts = async () => {
			const { rows } = await kit.pool.query<{
				transactions: number;
				ledger_entries: number;
				payment_intents: number;
				unmatched_events: number;
			}>(
				`select
				   (select count(*)::int from transactions) as transactions,
				   (select count(*)::int from ledger_entries) as ledger_entries,
				   (select count(*)::int from payment_intents) as payment_intents,
				   (select count(*)::int from events where type = $1) as unmatched_events`,
				[EventsEnum.PAYMENT_RECEIPT_UNMATCHED],
			);
			return rows[0]!;
		};

		test("step 1: a receipt matching only by adapter hint settles that intent and invoice", async () => {
			const invoice = await seedOpenInvoice(150_000);
			const { intent, attempt } = await seedIntentWithAttempt({
				invoice,
				amount: 150_000,
				flow: "PAYER_TRANSFER",
			});

			const outcome = await settle(
				c2bBody({
					transId: "QKMATCH001",
					billRef: "UNRELATED-REF",
					amountShillings: "1500",
				}),
				{ adapterHint: { kind: "attempt", attemptId: attempt.id } },
			);

			expect(outcome).toBe("recovered");
			expect(await invoiceRow(invoice.rawId)).toEqual({
				status: InvoiceStatus.PAID,
				amount_paid: 150_000,
				amount_due: 0,
			});
			expect(await receiptRow("QKMATCH001")).toMatchObject({
				status: "SETTLED",
				matched_invoice_id: invoice.rawId,
				payment_intent_id: stripPrefix(intent.id),
			});
			expect(await attemptRow(attempt.id)).toMatchObject({
				status: "SUCCEEDED",
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("step 2: a receipt matching only by push prompt link settles that prompt", async () => {
			const invoice = await seedOpenInvoice(150_000);
			const { intent, attempt } = await seedIntentWithAttempt({
				invoice,
				amount: 150_000,
				flow: "PUSH_PROMPT",
				providerReference: "ws_CO_ONLY_PROMPT",
			});

			const outcome = await settle(
				c2bBody({
					transId: "QKMATCH002",
					billRef: "UNRELATED-REF",
					amountShillings: "1500",
				}),
				{ pushPromptReference: "ws_CO_ONLY_PROMPT" },
			);

			expect(outcome).toBe("recovered");
			expect(await invoiceRow(invoice.rawId)).toEqual({
				status: InvoiceStatus.PAID,
				amount_paid: 150_000,
				amount_due: 0,
			});
			expect(await receiptRow("QKMATCH002")).toMatchObject({
				status: "SETTLED",
				matched_invoice_id: invoice.rawId,
				payment_intent_id: stripPrefix(intent.id),
			});
			expect(await attemptRow(attempt.id)).toMatchObject({
				status: "SUCCEEDED",
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("step 3: a receipt matching only by attempt match key settles that attempt and invoice", async () => {
			const invoice = await seedOpenInvoice(150_000);
			const { intent, attempt } = await seedIntentWithAttempt({
				invoice,
				amount: 150_000,
				flow: "PAYER_TRANSFER",
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey({
				attempt_id: attempt.id,
				provider: "DARAJA",
				network: "mpesa",
				match_key: "PAY-ATTEMPT-KEY-003",
			});

			const outcome = await settle(
				c2bBody({
					transId: "QKMATCH003",
					billRef: "PAY-ATTEMPT-KEY-003",
					amountShillings: "1500",
				}),
			);

			expect(outcome).toBe("recovered");
			expect(await invoiceRow(invoice.rawId)).toEqual({
				status: InvoiceStatus.PAID,
				amount_paid: 150_000,
				amount_due: 0,
			});
			expect(await receiptRow("QKMATCH003")).toMatchObject({
				status: "SETTLED",
				matched_invoice_id: invoice.rawId,
				payment_intent_id: stripPrefix(intent.id),
			});
			expect(await attemptRow(attempt.id)).toMatchObject({
				status: "SUCCEEDED",
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("step 4: a C2B payment of KES 1,500 whose account reference is an open invoice settles that invoice", async () => {
			const invoice = await seedOpenInvoice(150_000);

			const outcome = await settle(
				c2bBody({
					transId: "QKMATCH004",
					billRef: invoice.number,
					amountShillings: "1500",
				}),
			);

			expect(outcome).toBe("recovered");
			expect(await invoiceRow(invoice.rawId)).toEqual({
				status: InvoiceStatus.PAID,
				amount_paid: 150_000,
				amount_due: 0,
			});
			expect(await receiptRow("QKMATCH004")).toMatchObject({
				status: "SETTLED",
				matched_invoice_id: invoice.rawId,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("step 5: a receipt matching only by customer account reference credits that customer", async () => {
			const customer = await seedCustomer();

			const outcome = await settle(
				c2bBody({
					transId: "QKMATCH005",
					billRef: customer.reference,
					amountShillings: "1500",
				}),
			);

			expect(outcome).toBe("recovered");
			expect(await customerBalance(customer.rawId)).toBe(150_000);
			expect(await receiptRow("QKMATCH005")).toMatchObject({
				status: "SETTLED",
				matched_invoice_id: null,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("step 6: a receipt matching nothing moves to UNMATCHED, keeps raw data, and settles nothing", async () => {
			const openInvoice = await seedOpenInvoice(150_000);
			const body = c2bBody({
				transId: "QKMATCH006",
				billRef: "NO-SUCH-TARGET",
				amountShillings: "1500",
			});

			const outcome = await settle(body);

			expect(outcome).toBe("unmatched");
			const stored = await receiptRow("QKMATCH006");
			expect(stored).toMatchObject({
				status: "UNMATCHED",
				matched_invoice_id: null,
				payment_intent_id: null,
			});
			expect(stored.raw_payload).toMatchObject({
				payload: expect.objectContaining({
					TransID: "QKMATCH006",
					BillRefNumber: "NO-SUCH-TARGET",
				}),
			});
			expect(await invoiceRow(openInvoice.rawId)).toEqual({
				status: InvoiceStatus.OPEN,
				amount_paid: 0,
				amount_due: 150_000,
			});
			expect(await customerBalance(openInvoice.customer.rawId)).toBe(0);
			expect(await settlementCounts()).toEqual({
				transactions: 0,
				ledger_entries: 0,
				payment_intents: 0,
				unmatched_events: 1,
			});
		}, 60_000);

		test("step 6: a DETECTED receipt that matches nothing transitions to UNMATCHED and settles nothing", async () => {
			const body = c2bBody({
				transId: "QKMATCH006B",
				billRef: "UNKNOWN-REF-2",
				amountShillings: "1500",
			});
			await recordUnverifiedC2BConfirmation(
				// SAFETY: recordUnverifiedC2BConfirmation reads only ctx.context and ctx.body.
				{ context, body } as never,
				body,
				"no_transaction_status_result",
			);
			expect((await receiptRow("QKMATCH006B")).status).toBe("DETECTED");

			await settle(body);

			const stored = await receiptRow("QKMATCH006B");
			expect(stored).toMatchObject({
				status: "UNMATCHED",
				matched_invoice_id: null,
				payment_intent_id: null,
			});
			expect(stored.raw_payload).toMatchObject({
				payload: expect.objectContaining({ TransID: "QKMATCH006B" }),
			});
			expect(await settlementCounts()).toEqual({
				transactions: 0,
				ledger_entries: 0,
				payment_intents: 0,
				unmatched_events: 1,
			});
		}, 60_000);

		test("priority: a receipt carrying both a push prompt link and an invoice reference for a different invoice matches the push prompt", async () => {
			const promptInvoice = await seedOpenInvoice(150_000, "INV-A");
			const otherInvoice = await seedOpenInvoice(150_000, "INV-B");
			const { intent, attempt } = await seedIntentWithAttempt({
				invoice: promptInvoice,
				amount: 150_000,
				flow: "PUSH_PROMPT",
				providerReference: "ws_CO_PROMPT_A",
			});

			const outcome = await settle(
				c2bBody({
					transId: "QKPRIO2V4A",
					billRef: otherInvoice.number,
					amountShillings: "1500",
				}),
				{ pushPromptReference: "ws_CO_PROMPT_A" },
			);

			expect(outcome).toBe("recovered");
			expect(await invoiceRow(promptInvoice.rawId)).toEqual({
				status: InvoiceStatus.PAID,
				amount_paid: 150_000,
				amount_due: 0,
			});
			expect(await invoiceRow(otherInvoice.rawId)).toEqual({
				status: InvoiceStatus.OPEN,
				amount_paid: 0,
				amount_due: 150_000,
			});
			expect(await receiptRow("QKPRIO2V4A")).toMatchObject({
				status: "SETTLED",
				matched_invoice_id: promptInvoice.rawId,
				payment_intent_id: stripPrefix(intent.id),
			});
			expect(await attemptRow(attempt.id)).toMatchObject({
				status: "SUCCEEDED",
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("priority: an already-succeeded push prompt link beats an invoice reference for a different open invoice", async () => {
			const promptInvoice = await seedOpenInvoice(150_000, "INV-PA");
			const otherInvoice = await seedOpenInvoice(150_000, "INV-PB");
			const { intent } = await seedIntentWithAttempt({
				invoice: promptInvoice,
				amount: 150_000,
				flow: "PUSH_PROMPT",
				providerReference: "ws_CO_PAID_A",
				intentStatus: PaymentIntentStatus.SUCCEEDED,
				attemptStatus: "SUCCEEDED",
				receiptNumber: "QKPRIO2V4B",
			});
			await kit.pool.query(
				`update invoices set status = 'PAID', amount_paid = 150000, amount_due = 0, paid_at = now() where id = $1`,
				[promptInvoice.rawId],
			);

			const outcome = await settle(
				c2bBody({
					transId: "QKPRIO2V4B",
					billRef: otherInvoice.number,
					amountShillings: "1500",
				}),
			);

			expect(outcome).toBe("recovered");
			expect(await invoiceRow(otherInvoice.rawId)).toEqual({
				status: InvoiceStatus.OPEN,
				amount_paid: 0,
				amount_due: 150_000,
			});
			expect(await receiptRow("QKPRIO2V4B")).toMatchObject({
				status: "SETTLED",
				payment_intent_id: stripPrefix(intent.id),
				matched_invoice_id: null,
			});
		}, 60_000);

		test("priority: step 1 (adapter hint) beats step 2 (push prompt), step 3 (match key), step 4 (invoice) and step 5 (account reference)", async () => {
			const hintInvoice = await seedOpenInvoice(150_000, "INV-H1");
			const promptInvoice = await seedOpenInvoice(150_000, "INV-P2");
			const keyInvoice = await seedOpenInvoice(150_000, "INV-K3");
			const refInvoice = await seedOpenInvoice(150_000, "INV-R4");
			const accountCustomer = await seedCustomer();

			const hint = await seedIntentWithAttempt({
				invoice: hintInvoice,
				amount: 150_000,
				flow: "PAYER_TRANSFER",
			});
			await seedIntentWithAttempt({
				invoice: promptInvoice,
				amount: 150_000,
				flow: "PUSH_PROMPT",
				providerReference: "ws_CO_P2",
			});
			const keyed = await seedIntentWithAttempt({
				invoice: keyInvoice,
				amount: 150_000,
				flow: "PAYER_TRANSFER",
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey({
				attempt_id: keyed.attempt.id,
				provider: "DARAJA",
				network: "mpesa",
				match_key: "KEY-3",
			});

			const outcome = await settle(
				c2bBody({
					transId: "QKPRIO1VALL",
					billRef: accountCustomer.reference,
					invoiceNumber: refInvoice.number,
					amountShillings: "1500",
				}),
				{
					adapterHint: { kind: "attempt", attemptId: hint.attempt.id },
					pushPromptReference: "ws_CO_P2",
					matchKeys: ["KEY-3"],
				},
			);

			expect(outcome).toBe("recovered");
			expect((await invoiceRow(hintInvoice.rawId)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect((await invoiceRow(promptInvoice.rawId)).status).toBe(
				InvoiceStatus.OPEN,
			);
			expect((await invoiceRow(keyInvoice.rawId)).status).toBe(
				InvoiceStatus.OPEN,
			);
			expect((await invoiceRow(refInvoice.rawId)).status).toBe(
				InvoiceStatus.OPEN,
			);
			expect(await customerBalance(accountCustomer.rawId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("priority: step 3 (attempt match key) beats step 4 (invoice reference) and step 5 (account reference)", async () => {
			const keyInvoice = await seedOpenInvoice(150_000, "INV-K3");
			const refInvoice = await seedOpenInvoice(150_000, "INV-R4");
			const accountCustomer = await seedCustomer();
			const keyed = await seedIntentWithAttempt({
				invoice: keyInvoice,
				amount: 150_000,
				flow: "PAYER_TRANSFER",
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey({
				attempt_id: keyed.attempt.id,
				provider: "DARAJA",
				network: "mpesa",
				match_key: refInvoice.number,
			});

			const outcome = await settle(
				c2bBody({
					transId: "QKPRIO3V45",
					billRef: accountCustomer.reference,
					invoiceNumber: refInvoice.number,
					amountShillings: "1500",
				}),
				{ matchKeys: [refInvoice.number] },
			);

			expect(outcome).toBe("recovered");
			expect((await invoiceRow(keyInvoice.rawId)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect((await invoiceRow(refInvoice.rawId)).status).toBe(
				InvoiceStatus.OPEN,
			);
			expect(await customerBalance(accountCustomer.rawId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("priority: step 4 (invoice reference) beats step 5 (account reference)", async () => {
			const refInvoice = await seedOpenInvoice(150_000, "INV-R4");
			const accountCustomer = await seedCustomer();

			const outcome = await settle(
				c2bBody({
					transId: "QKPRIO4V5",
					billRef: accountCustomer.reference,
					invoiceNumber: refInvoice.number,
					amountShillings: "1500",
				}),
			);

			expect(outcome).toBe("recovered");
			expect((await invoiceRow(refInvoice.rawId)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect(await customerBalance(accountCustomer.rawId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a second distinct transfer hitting a held key on an already-SUCCEEDED intent stays UNMATCHED and replays as duplicate", async () => {
			const invoice = await seedOpenInvoice(150_000, "INV-DOUBLE");
			const keyed = await seedIntentWithAttempt({
				invoice,
				amount: 150_000,
				flow: "PAYER_TRANSFER",
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey({
				attempt_id: keyed.attempt.id,
				provider: "DARAJA",
				network: "mpesa",
				match_key: "HOLD-DOUBLE-1",
			});

			const firstOutcome = await settle(
				c2bBody({
					transId: "QKDOUBLE1",
					billRef: "HOLD-DOUBLE-1",
					amountShillings: "1500",
				}),
				{ matchKeys: ["HOLD-DOUBLE-1"] },
			);
			expect(firstOutcome).toBe("recovered");
			expect((await invoiceRow(invoice.rawId)).status).toBe(InvoiceStatus.PAID);

			const secondOutcome = await settle(
				c2bBody({
					transId: "QKDOUBLE2",
					billRef: "HOLD-DOUBLE-1",
					amountShillings: "1500",
				}),
				{ matchKeys: ["HOLD-DOUBLE-1"] },
			);
			expect(secondOutcome).toBe("unmatched");
			const secondReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"QKDOUBLE2",
				);
			expect(secondReceipt?.status).toBe("UNMATCHED");
			expect(secondReceipt?.payment_intent_id).toBeNull();

			const replayOutcome = await settle(
				c2bBody({
					transId: "QKDOUBLE2",
					billRef: "HOLD-DOUBLE-1",
					amountShillings: "1500",
				}),
				{ matchKeys: ["HOLD-DOUBLE-1"] },
			);
			expect(replayOutcome).toBe("duplicate");
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);
	},
);
