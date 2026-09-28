import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	PaymentProviders,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { pauseSubscription } from "@/core/api/routes/subscriptions/index";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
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
	"subscription pause and resume (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "subscription-pause-resume-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		// Better Call's concrete endpoint type is erased by the endpoint tree;
		// direct calls restore only its call shape.
		const invoke = async (
			endpoint: unknown,
			input: { params: Record<string, string>; body: Record<string, unknown> },
			ctx: PaymentContext = context,
		) => {
			const response = (await (endpoint as DirectEndpoint)({
				method: "POST",
				...input,
				context: ctx,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			return { status: response.status, body: await response.json() };
		};

		const pause = (
			id: string,
			body: Record<string, unknown>,
			ctx: PaymentContext = context,
		) => invoke(pauseSubscription(rateLimiters), { params: { id }, body }, ctx);

		let seq = 0;
		// An ACTIVE SEND_INVOICE subscription whose cycle invoice is OPEN with a
		// live payment intent and an earlier canceled one.
		const seedBilledSubscription = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `pause-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Pause plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			const invoiceId = rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			await kit.internalAdapter.finalizeInvoice(invoiceId);

			const canceledIntent = await kit.internalAdapter.createPaymentIntent({
				amount: 30_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
				invoice_id: invoiceId,
				subscription_id: subscription.id,
			});
			await kit.pool.query(
				"update payment_intents set status = 'CANCELED', canceled_at = now() where id = $1",
				[stripPrefix(canceledIntent.id)],
			);
			const liveIntent = await kit.internalAdapter.createPaymentIntent({
				amount: 30_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
				invoice_id: invoiceId,
				subscription_id: subscription.id,
			});

			return {
				subscription,
				invoiceId,
				liveIntent: stripPrefix(liveIntent.id),
				canceledIntent: stripPrefix(canceledIntent.id),
			};
		};

		const invoiceStatus = async (id: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[id],
			);
			return rows[0]?.status;
		};

		const intentStatus = async (id: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from payment_intents where id = $1",
				[id],
			);
			return rows[0]?.status;
		};

		const subscriptionStatus = async (id: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[stripPrefix(id)],
			);
			return rows[0]?.status;
		};

		const eventTypes = async (objectId: string) => {
			const { rows } = await kit.pool.query<{ type: string }>(
				"select type from events where object_id = $1 order by created_at",
				[stripPrefix(objectId)],
			);
			return rows.map((row) => row.type);
		};

		const auditActions = async (objectType: string, objectId: string) => {
			const { rows } = await kit.pool.query<{
				action: string;
				actor_type: string;
			}>(
				"select action, actor_type from audit_logs where object_type = $1 and object_id in ($2, $3) order by created_at",
				[objectType, objectId, stripPrefix(objectId)],
			);
			return rows.map((row) => `${row.actor_type}:${row.action}`);
		};

		describe("pause behaviour", () => {
			test("VOID voids through the invoice logic and cancels the live intent", async () => {
				const { subscription, invoiceId, liveIntent, canceledIntent } =
					await seedBilledSubscription();

				const answer = await pause(subscription.id, { pause_behavior: "VOID" });

				expect(answer.status).toBe(200);
				expect(await invoiceStatus(invoiceId)).toBe("VOID");
				expect(await eventTypes(invoiceId)).toContain("invoice.voided");
				expect(await auditActions("invoice", invoiceId)).toContain(
					"API:UPDATE",
				);
				expect(await intentStatus(liveIntent)).toBe("CANCELED");
				expect(await eventTypes(liveIntent)).toContain(
					"payment_intent.canceled",
				);
				expect(await auditActions("payment_intent", liveIntent)).toContain(
					"API:CANCEL",
				);
				expect(await eventTypes(canceledIntent)).not.toContain(
					"payment_intent.canceled",
				);
			});

			test("KEEP_AS_DRAFT leaves an issued invoice open and its intent live", async () => {
				const { subscription, invoiceId, liveIntent } =
					await seedBilledSubscription();
				const { rows: before } = await kit.pool.query(
					"select number, finalized_at from invoices where id = $1",
					[invoiceId],
				);

				const answer = await pause(subscription.id, {
					pause_behavior: "KEEP_AS_DRAFT",
				});

				expect(answer.status).toBe(200);
				const { rows: after } = await kit.pool.query(
					"select status, number, finalized_at from invoices where id = $1",
					[invoiceId],
				);
				expect(after[0]).toEqual({ status: "OPEN", ...before[0] });
				expect(await intentStatus(liveIntent)).toBe("REQUIRES_CONFIRMATION");
			});

			test("MARK_UNCOLLECTIBLE marks through the invoice logic", async () => {
				const { subscription, invoiceId } = await seedBilledSubscription();

				const answer = await pause(subscription.id, {
					pause_behavior: "MARK_UNCOLLECTIBLE",
				});

				expect(answer.status).toBe(200);
				expect(await invoiceStatus(invoiceId)).toBe("UNCOLLECTIBLE");
				expect(await eventTypes(invoiceId)).toContain(
					"invoice.marked_uncollectible",
				);
				expect(await auditActions("invoice", invoiceId)).toContain(
					"API:UPDATE",
				);
			});

			test("VOID refuses while a payment for the invoice is in progress", async () => {
				const { subscription, invoiceId, liveIntent } =
					await seedBilledSubscription();
				await kit.pool.query(
					"update payment_intents set status = 'PROCESSING' where id = $1",
					[liveIntent],
				);

				const failure = await pause(subscription.id, {
					pause_behavior: "VOID",
				}).then(
					() => null,
					(error: unknown) =>
						error instanceof EndpointError ? error.cause : error,
				);

				expect(failure).toBeInstanceOf(ApiError);
				expect((failure as ApiError).errorCode).toBe("PAYMENT_IN_PROGRESS");
				expect(Number((failure as ApiError).statusCode)).toBe(409);
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.ACTIVE,
				);
				expect(await invoiceStatus(invoiceId)).toBe("OPEN");
				expect(await intentStatus(liveIntent)).toBe("PROCESSING");
				expect(await eventTypes(subscription.id)).not.toContain(
					"subscription.paused",
				);
			});

			test("an invoice write that fails rolls the pause back", async () => {
				const { subscription, invoiceId, liveIntent } =
					await seedBilledSubscription();
				const failingAudit = {
					...context,
					internalAdapter: {
						...kit.internalAdapter,
						createAuditLog: async (
							log: Parameters<typeof kit.internalAdapter.createAuditLog>[0],
						) => {
							if (log.object_type === "invoice") {
								throw new Error("audit write failed");
							}
							return kit.internalAdapter.createAuditLog(log);
						},
					},
				} as unknown as PaymentContext;

				await expect(
					pause(subscription.id, { pause_behavior: "VOID" }, failingAudit),
				).rejects.toThrow("audit write failed");

				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.ACTIVE,
				);
				expect(await invoiceStatus(invoiceId)).toBe("OPEN");
				expect(await intentStatus(liveIntent)).toBe("REQUIRES_CONFIRMATION");
				expect(await eventTypes(subscription.id)).not.toContain(
					"subscription.paused",
				);
				expect(await eventTypes(invoiceId)).not.toContain("invoice.voided");
			});
		});

		describe("resume date", () => {
			test("a resumes_at that is not in the future is refused", async () => {
				const { subscription } = await seedBilledSubscription();

				for (const resumesAt of [
					Math.floor(Date.now() / 1000) - 60,
					Math.floor(Date.now() / 1000),
				]) {
					const failure = await pause(subscription.id, {
						resumes_at: resumesAt,
					}).then(
						() => null,
						(error: unknown) =>
							error instanceof EndpointError ? error.cause : error,
					);

					expect(failure).toBeInstanceOf(ApiError);
					expect((failure as ApiError).errorCode).toBe("RESUMES_AT_IN_PAST");
					expect(Number((failure as ApiError).statusCode)).toBe(400);
				}
				expect(await subscriptionStatus(subscription.id)).toBe(
					SubscriptionStatus.ACTIVE,
				);
			});
		});
	},
);
