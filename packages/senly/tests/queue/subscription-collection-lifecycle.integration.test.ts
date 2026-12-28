import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleInvoiceAutoCharge,
	handleInvoiceDunningSweep,
	handleInvoiceFinalize,
	runInvoiceDunningAction,
} from "@/core/queue/workers/invoices";
import {
	handleAttemptSend,
	type NeutralJobDependencies,
} from "@/core/queue/workers/neutral-payment-jobs";
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const LIVE_INTENT_STATUSES = ["REQUIRES_CONFIRMATION", "PROCESSING"];
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"subscription invoice collection across cancel, dunning and expiry (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let uninstall: () => void;

		beforeAll(async () => {
			uninstall = installCatalog({
				providers: { daraja: testDarajaProvider(darajaFixtureEnv()) },
				transfers: [],
				mode: "test",
			});
			const paymentRegistry = createTestPaymentRegistry();
			kit = await createTestDatabase(DEFAULT_VERSION, () => paymentRegistry);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				email: true,
				prefix: `test-collection-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			uninstall();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		let seq = 0;
		const next = () => {
			seq += 1;
			return String(seq);
		};

		const seedPrice = async (unitAmount: number) => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedCustomer = () => {
			const key = next();
			return kit.internalAdapter.createCustomer({
				email: `collection-${key}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${key.padStart(8, "0")}`,
			});
		};

		const subscribeSendInvoice = async (priceId: string) => {
			const customer = await seedCustomer();
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		const subscribeChargeAutomatically = async (priceId: string) => {
			const customer = await seedCustomer();
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: {
					type: "phone",
					value: customer.phone_number ?? "+254700000000",
				},
				provider: "daraja",
			});
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				payment_method_id: method.id,
				cancel_at_period_end: false,
			});
			const {
				rows: [first],
			} = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			await kit.internalAdapter.finalizeInvoice(first!.id);
			return subscription;
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				auto_advance: boolean;
			}>(
				"select id, status, auto_advance from invoices where subscription_id = $1 order by created_at, id",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const subscriptionStatus = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			return rows[0]?.status;
		};

		const liveIntentsFor = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ id: string; status: string }>(
				"select id, status from payment_intents where invoice_id = $1",
				[invoiceId],
			);
			return rows.filter((intent) =>
				LIVE_INTENT_STATUSES.includes(intent.status),
			);
		};

		const queuedPaymentInitiations = async () =>
			(await queues.payment.getJobs(["waiting", "delayed", "prioritized"]))
				.map((job) => job.name)
				.filter(
					(name) =>
						name.startsWith("payment:initiate") ||
						name === "payment:attempt_send",
				);

		const cancelNow = (subscriptionId: string) =>
			runWithTransaction(kit.adapter, () =>
				kit.internalAdapter.cancelSubscription(subscriptionId, {
					cancel_at_period_end: false,
					prorate: false,
				}),
			);

		const autoChargeJob = (invoiceId: string, id: string) => {
			// SAFETY: the auto-charge handler reads only id and data from the job.
			const job = {
				id,
				data: { type: "auto_charge", data: { invoice_id: invoiceId } },
			} as Job<InvoiceJobData>;
			return job;
		};

		describe("renewal and immediate cancellation", () => {
			test("an open send-invoice invoice past its due date gets no reminder", async () => {
				const price = await seedPrice(25_000);
				const subscription = await subscribeSendInvoice(price.id);
				const [draft] = await invoicesOf(subscription.id);
				await kit.internalAdapter.finalizeInvoice(draft!.id);
				await cancelNow(subscription.id);
				await kit.pool.query(
					"update invoices set due_date = now() - interval '1 hour', attempt_count = 0 where id = $1",
					[draft!.id],
				);
				const invoice = await kit.internalAdapter.findInvoiceById(draft!.id);

				const outcome = await runInvoiceDunningAction(
					context,
					invoice!,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.CANCELED,
				);
				expect(outcome).toBe("skipped");
				expect(await invoicesOf(subscription.id)).toEqual([
					{ id: draft!.id, status: "OPEN", auto_advance: false },
				]);
			});

			test("the dunning sweep leaves the canceled invoice out and still reminds a live one", async () => {
				const price = await seedPrice(25_000);
				const canceled = await subscribeSendInvoice(price.id);
				const live = await subscribeSendInvoice(price.id);
				const [canceledInvoice] = await invoicesOf(canceled.id);
				const [liveInvoice] = await invoicesOf(live.id);
				await kit.internalAdapter.finalizeInvoice(canceledInvoice!.id);
				await kit.internalAdapter.finalizeInvoice(liveInvoice!.id);
				await cancelNow(canceled.id);
				await kit.pool.query(
					"update invoices set due_date = now() - interval '1 hour', attempt_count = 0 where id = any($1)",
					[[canceledInvoice!.id, liveInvoice!.id]],
				);

				const swept = await handleInvoiceDunningSweep(
					context,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(swept).toMatchObject({ scanned: 1, reminded: 1 });
			});

			test("an auto-charge job queued before the cancel sends no STK prompt, even when run twice at once", async () => {
				const price = await seedPrice(25_000);
				const subscription = await subscribeChargeAutomatically(price.id);
				const [invoice] = await invoicesOf(subscription.id);
				await kit.pool.query(
					"update payment_intents set status = 'FAILED' where invoice_id = $1",
					[invoice!.id],
				);
				await kit.pool.query(
					"update subscriptions set status = 'PAST_DUE' where id = $1",
					[stripPrefix(subscription.id)],
				);
				await cancelNow(subscription.id);

				const runs = await Promise.allSettled(
					["dunning-after-cancel-1", "dunning-after-cancel-2"].map((id) =>
						handleInvoiceAutoCharge(
							context,
							autoChargeJob(invoice!.id, id),
							kit.internalAdapter,
							queues,
							kit.adapter,
						),
					),
				);

				expect(runs.map((run) => run.status)).toEqual([
					"fulfilled",
					"fulfilled",
				]);
				expect(await liveIntentsFor(invoice!.id)).toEqual([]);
				expect(await queuedPaymentInitiations()).toEqual([]);
				expect((await invoicesOf(subscription.id))[0]).toMatchObject({
					status: "OPEN",
					auto_advance: false,
				});
			});

			test("a cancel with no open invoice leaves the paid invoice untouched", async () => {
				const price = await seedPrice(25_000);
				const subscription = await subscribeSendInvoice(price.id);
				const [draft] = await invoicesOf(subscription.id);
				await kit.internalAdapter.finalizeInvoice(draft!.id);
				await kit.pool.query(
					"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, paid_at = now() where id = $1",
					[draft!.id],
				);

				await cancelNow(subscription.id);

				expect(await invoicesOf(subscription.id)).toEqual([
					{ id: draft!.id, status: "PAID", auto_advance: true },
				]);
			});

			const createRenewal = async () => {
				const price = await seedPrice(25_000);
				const subscription = await subscribeChargeAutomatically(price.id);
				const id = stripPrefix(subscription.id);
				await kit.pool.query(
					"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, paid_at = now() where subscription_id = $1",
					[id],
				);
				await kit.pool.query(
					"update payment_intents set status = 'SUCCEEDED', completed_at = now() where subscription_id = $1",
					[id],
				);
				const end = new Date(Math.floor((Date.now() - 1000) / 1000) * 1000);
				const start = new Date(end.getTime() - 30 * DAY_MS);
				await kit.pool.query(
					"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3, billing_cycle_anchor = $2 where id = $1",
					[id, start, end],
				);
				// SAFETY: the renewal handler reads only id and data from the job.
				const renewalJob = {
					id: "renewal-before-cancel",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscription.id,
							period_end: end.toISOString(),
						},
					},
				} as Job<SubscriptionJobData>;
				await handleSubscriptionRenewal(
					context,
					renewalJob,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				const renewal = (await invoicesOf(subscription.id)).find(
					(invoice) => invoice.status === "DRAFT",
				);
				expect(renewal).toMatchObject({ auto_advance: true });
				return { subscription, renewal: renewal! };
			};

			test("a renewal stays in draft until email delivery is configured", async () => {
				const { subscription, renewal } = await createRenewal();
				const [job] = await queues.invoice.getJobs([
					"waiting",
					"delayed",
					"prioritized",
				]);
				const finalize = (target: InternalQueues) =>
					handleInvoiceFinalize(
						context,
						job!,
						kit.internalAdapter,
						target,
						kit.adapter,
						DEFAULT_VERSION,
					);
				const missingEmail = { ...queues };
				delete missingEmail.email;
				await expect(finalize(missingEmail)).rejects.toMatchObject({
					errorCode: "SERVICE_UNAVAILABLE",
				});
				expect(
					await kit.internalAdapter.findInvoiceById(renewal.id),
				).toMatchObject({ status: "DRAFT", attempt_count: 0 });
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.ACTIVE,
				);
				await finalize(queues);
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				expect(
					await queues.email!.getJobs(["waiting", "delayed"]),
				).toHaveLength(1);
			});
			test("an unsent subscription prompt queued before the upgrade is retired and can be confirmed again", async () => {
				const { subscription, renewal } = await createRenewal();
				const store = kit.internalAdapter;
				await store.finalizeInvoice(renewal.id);
				const intent = await store.createPaymentIntent({
					amount: 25000,
					currency: Currency.KES,
					provider: "daraja",
					phone_number: "+254712345678",
					customer_id: subscription.customer_id,
					subscription_id: subscription.id,
					invoice_id: renewal.id,
				});
				const confirmed = await store.confirmPaymentIntent(intent.id);
				const attemptId = confirmed!.latest_attempt!.id;
				const deps: NeutralJobDependencies = {
					context,
					adapter: kit.adapter,
					internalAdapter: store,
					queues,
					apiVersion: DEFAULT_VERSION,
				};
				const result = await handleAttemptSend({ attempt_id: attemptId }, deps);
				expect(result.status).toBe("confirmation_required");
				expect(await store.findPaymentAttempt(attemptId)).toMatchObject({
					sent_at: null,
					status: "SUPERSEDED",
				});
				expect(await store.findPaymentIntentById(intent.id)).toMatchObject({
					status: "REQUIRES_CONFIRMATION",
				});
				const next = await store.confirmPaymentIntent(intent.id);
				expect(next?.status).toBe("PROCESSING");
				expect(next?.latest_attempt?.id).not.toBe(attemptId);
				await handleAttemptSend({ attempt_id: attemptId }, deps);
				expect(await store.findPaymentIntentById(intent.id)).toMatchObject({
					status: "PROCESSING",
				});
			});
			test("renewal emails one payment link and waits for the customer even if a stale charge job runs", async () => {
				const { subscription, renewal } = await createRenewal();
				const [job] = await queues.invoice.getJobs([
					"waiting",
					"delayed",
					"prioritized",
				]);
				expect(job?.data.type).toBe("finalize");
				await handleInvoiceFinalize(
					context,
					job!,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				const open = await kit.internalAdapter.findInvoiceById(renewal.id);
				expect(open).toMatchObject({
					status: "OPEN",
					attempt_count: 0,
					next_payment_attempt: null,
				});
				const schedule = await kit.internalAdapter.findInvoiceDunningState(
					renewal.id,
				);
				expect(schedule?.next_payment_attempt).toBeInstanceOf(Date);
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				await handleInvoiceFinalize(
					context,
					job!,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				expect(
					(await kit.internalAdapter.findInvoiceDunningState(renewal.id))
						?.next_payment_attempt,
				).toEqual(schedule?.next_payment_attempt);
				const scheduled = (
					await queues.subscription.getJobs([
						"waiting",
						"delayed",
						"prioritized",
					])
				).filter((job) => job.data.type === "dunning");
				expect(scheduled).toHaveLength(1);
				expect(scheduled[0]?.data).toMatchObject({ data: { attempt: 1 } });
				expect(
					(
						await queues.invoice.getJobs(["waiting", "delayed", "prioritized"])
					).map((job) => job.data.type),
				).not.toContain("auto_charge");
				await handleInvoiceAutoCharge(
					context,
					autoChargeJob(renewal.id, "stale-charge"),
					kit.internalAdapter,
					queues,
					kit.adapter,
				);
				const token = await kit.internalAdapter.findInvoicePaymentToken(
					renewal.id,
				);
				expect(token).toMatch(/^pay_/);
				const emails = await queues.email!.getJobs([
					"waiting",
					"delayed",
					"prioritized",
				]);
				expect(emails.map((job) => job.data)).toMatchObject([
					{
						type: "invoice.finalized",
						data: {
							amount_due: 25000,
							currency: "KES",
							payment_link: `https://merchant.example.com/pay/${token}`,
						},
					},
				]);
				expect(await liveIntentsFor(renewal.id)).toEqual([]);
				expect(await queuedPaymentInitiations()).toEqual([]);
			});

			test("a renewal draft left after the cancel is not finalized or auto-charged", async () => {
				const { subscription, renewal } = await createRenewal();
				await queues.invoice.obliterate({ force: true });

				await cancelNow(subscription.id);
				// SAFETY: the finalize handler reads only id and data from the job.
				const finalizeJob = {
					id: "finalize-after-cancel",
					data: { type: "finalize", data: { invoice_id: renewal!.id } },
				} as Job<InvoiceJobData>;
				await handleInvoiceFinalize(
					context,
					finalizeJob,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				await handleInvoiceAutoCharge(
					context,
					autoChargeJob(renewal!.id, "auto-charge-after-cancel"),
					kit.internalAdapter,
					queues,
					kit.adapter,
				);

				expect(
					(await invoicesOf(subscription.id)).find(
						(invoice) => invoice.id === renewal!.id,
					),
				).toMatchObject({ status: "DRAFT", auto_advance: false });
				const { rows: finalized } = await kit.pool.query(
					"select 1 from events where type = 'invoice.finalized' and object_id = $1",
					[stripPrefix(renewal!.id)],
				);
				expect(finalized).toEqual([]);
				expect(
					(await queues.invoice.getJobs(["waiting", "delayed", "prioritized"]))
						.map((job) => job.data.type)
						.filter((type) => type === "auto_charge"),
				).toEqual([]);
				expect(await liveIntentsFor(renewal!.id)).toEqual([]);
				expect(await queuedPaymentInitiations()).toEqual([]);
			});

			test("a cancel that commits while an auto-charge is running sends no STK prompt", async () => {
				const price = await seedPrice(25_000);
				const subscription = await subscribeChargeAutomatically(price.id);
				const [invoice] = await invoicesOf(subscription.id);
				await kit.pool.query(
					"update payment_intents set status = 'FAILED' where invoice_id = $1",
					[invoice!.id],
				);
				await kit.pool.query(
					"update subscriptions set status = 'PAST_DUE' where id = $1",
					[stripPrefix(subscription.id)],
				);
				let canceled = false;
				const cancelingAdapter: InternalAdapter = {
					...kit.internalAdapter,
					findPaymentMethodPayer: async (...args) => {
						const method = await kit.internalAdapter.findPaymentMethodPayer(
							...args,
						);
						if (!canceled) {
							canceled = true;
							await cancelNow(subscription.id);
						}
						return method;
					},
				};

				await handleInvoiceAutoCharge(
					context,
					autoChargeJob(invoice!.id, "cancel-mid-charge"),
					cancelingAdapter,
					queues,
					kit.adapter,
				);

				expect(canceled).toBe(true);
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.CANCELED,
				);
				expect(await liveIntentsFor(invoice!.id)).toEqual([]);
				expect(await queuedPaymentInitiations()).toEqual([]);
			});
		});

		test("an overdue open invoice with a saved phone waits for customer action", async () => {
			const price = await seedPrice(25_000);
			const subscription = await subscribeChargeAutomatically(price.id);
			const [invoice] = await invoicesOf(subscription.id);
			await kit.pool.query(
				"update payment_intents set status = 'FAILED' where invoice_id = $1",
				[invoice!.id],
			);
			await kit.pool.query(
				"update subscriptions set status = 'PAST_DUE' where id = $1",
				[stripPrefix(subscription.id)],
			);

			await handleInvoiceAutoCharge(
				context,
				autoChargeJob(invoice!.id, "dunning-live"),
				kit.internalAdapter,
				queues,
				kit.adapter,
			);

			expect(await liveIntentsFor(invoice!.id)).toEqual([]);
			expect(await queuedPaymentInitiations()).toEqual([]);
		});

		describe("a send-invoice invoice that goes uncollectible", () => {
			const seedBenefitedSendInvoiceSubscription = async () => {
				const price = await seedPrice(25_000);
				const benefit = await kit.internalAdapter.createBenefit({
					type: BenefitType.CUSTOM,
					name: `Access ${next()}`,
					slug: `access-${next()}`,
					properties: {},
				});
				await kit.internalAdapter.attachProductBenefit(
					price.product_id,
					benefit.id,
				);
				const subscription = await subscribeSendInvoice(price.id);
				const grant = await kit.internalAdapter.createBenefitGrant({
					benefit_id: benefit.id,
					customer_id: subscription.customer_id,
					subscription_id: subscription.id,
					properties: {},
				});
				await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
					grant.id,
					[BenefitGrantStatus.PENDING],
					{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
				);
				const [draft] = await invoicesOf(subscription.id);
				await kit.internalAdapter.finalizeInvoice(draft!.id);
				const periodEnd = new Date(
					Math.floor(Date.now() / 1000) * 1000 - 1_000,
				);
				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = $2 where id = $1",
					[
						stripPrefix(subscription.id),
						new Date(periodEnd.getTime() - 30 * 86_400_000),
						periodEnd,
					],
				);
				await kit.pool.query(
					"update invoices set due_date = now() - interval '8 days', attempt_count = 3 where id = $1",
					[draft!.id],
				);
				return {
					subscription,
					invoiceId: draft!.id,
					grantId: stripPrefix(grant.id),
					periodEnd,
				};
			};

			const grantStatus = async (grantId: string) => {
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from benefit_grants where id = $1",
					[grantId],
				);
				return rows[0]?.status;
			};

			const unpaidEvents = async (subscriptionId: string) => {
				const { rows } = await kit.pool.query<{
					data: { previous_attributes: { status?: string } };
				}>(
					"select data from events where type = 'subscription.updated' and object_id = $1",
					[stripPrefix(subscriptionId)],
				);
				return rows.map((row) => row.data.previous_attributes);
			};

			test("moves the subscription to UNPAID, revokes its benefits and stops renewals", async () => {
				const { subscription, invoiceId, grantId, periodEnd } =
					await seedBenefitedSendInvoiceSubscription();
				const overdue = await kit.internalAdapter.findInvoiceById(invoiceId);

				const outcome = await runInvoiceDunningAction(
					context,
					overdue!,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				// SAFETY: the renewal handler reads only id and data from the job.
				const renewalJob = {
					id: "renew-after-uncollectible",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscription.id,
							period_end: periodEnd.toISOString(),
						},
					},
				} as Job<SubscriptionJobData>;
				await handleSubscriptionRenewal(
					context,
					renewalJob,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(outcome).toBe("uncollectible");
				expect({
					status: await subscriptionStatus(subscription.id),
					invoices: (await invoicesOf(subscription.id)).map(
						(invoice) => invoice.status,
					),
					grant: await grantStatus(grantId),
					events: await unpaidEvents(subscription.id),
				}).toEqual({
					status: SubscriptionStatus.UNPAID,
					invoices: ["UNCOLLECTIBLE", "DRAFT"],
					grant: BenefitGrantStatus.REVOKED,
					events: [{ status: SubscriptionStatus.ACTIVE }],
				});
			});

			test("two sweeps racing on the invoice record one UNPAID change", async () => {
				const { subscription, invoiceId } =
					await seedBenefitedSendInvoiceSubscription();
				const overdue = await kit.internalAdapter.findInvoiceById(invoiceId);

				const outcomes = await Promise.allSettled(
					[1, 2].map(() =>
						runInvoiceDunningAction(
							context,
							overdue!,
							kit.internalAdapter,
							queues,
							kit.adapter,
							DEFAULT_VERSION,
						),
					),
				);

				expect(
					outcomes
						.map((outcome) =>
							outcome.status === "fulfilled" ? outcome.value : "rejected",
						)
						.sort(),
				).toEqual(["skipped", "uncollectible"]);
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.UNPAID,
				);
				expect(await unpaidEvents(subscription.id)).toEqual([
					{ status: SubscriptionStatus.ACTIVE },
				]);
			});

			test("a one-off invoice with no subscription goes uncollectible on its own", async () => {
				const customer = await seedCustomer();
				const invoice = await kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
				await kit.internalAdapter.createInvoiceItem({
					invoice_id: invoice.id,
					description: "Setup fee",
					quantity: 1,
					unit_amount: 5_000,
					currency: Currency.KES,
				});
				await kit.internalAdapter.finalizeInvoice(stripPrefix(invoice.id));
				await kit.pool.query(
					"update invoices set due_date = now() - interval '8 days', attempt_count = 3 where id = $1",
					[stripPrefix(invoice.id)],
				);
				const overdue = await kit.internalAdapter.findInvoiceById(
					stripPrefix(invoice.id),
				);

				expect(
					await runInvoiceDunningAction(
						context,
						overdue!,
						kit.internalAdapter,
						queues,
						kit.adapter,
						DEFAULT_VERSION,
					),
				).toBe("uncollectible");
			});
		});
	},
);
