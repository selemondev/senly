import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	markUncollectible,
	voidInvoice,
} from "@/core/api/routes/invoices/index";
import { stripPrefix } from "@/core/db/utils";
import type { InvoiceResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"closing an invoice with a payment attached (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		const emittedEvents: Array<{
			type?: string;
			data?: { resource?: { id?: string } | null };
		}> = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: partialFake<PaymentContext["options"]>({
					version: "2026-11-26",
				}),
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: {
					emit: <T>(value: T) => {
						// SAFETY: emitted runtime events carry optional type and data.resource.id fields.
						emittedEvents.push(value as (typeof emittedEvents)[number]);
						return value;
					},
				},
				requestId: "invoice-inflight-payment-test",
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		// STRUCTURAL: accepts any invoice route endpoint and invokes it through DirectEndpoint with asResponse.
		const post = async (endpoint: unknown, id: string) => {
			// SAFETY: invoice route endpoints are callable through DirectEndpoint.
			const call = endpoint as DirectEndpoint;
			// SAFETY: calling a route endpoint with asResponse: true resolves to a Response.
			const response = (await call({
				method: "POST",
				params: { id },
				body: {},
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: void and mark-uncollectible endpoints return an InvoiceResponse JSON body.
			return (await response.json()) as InvoiceResponse;
		};

		const failureOf = async <T>(
			operation: Promise<T>,
		): Promise<Error | null> => {
			try {
				await operation;
				return null;
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (cause instanceof Error) return cause;
				throw new Error(`Expected Error rejection, got ${String(cause)}`);
			}
		};

		let seq = 0;
		const seedOpenInvoiceWithIntent = async (status: PaymentIntentStatus) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `inflight-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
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
			const invoice = await kit.internalAdapter.finalizeInvoice(draft.id);
			if (!invoice) throw new Error("finalize returned nothing");
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: invoice.amount_due,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoice.id,
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[stripPrefix(intent.id), status],
			);
			return { invoiceId: invoice.id, intentId: intent.id };
		};

		const statusesOf = async (invoiceId: string, intentId: string) => {
			const { rows: invoices } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[stripPrefix(invoiceId)],
			);
			const { rows: intents } = await kit.pool.query<{
				status: string;
				metadata: { cancellation_reason?: string };
			}>("select status, metadata from payment_intents where id = $1", [
				stripPrefix(intentId),
			]);
			return {
				invoice: invoices[0]?.status,
				intent: intents[0]?.status,
				cancellationReason: intents[0]?.metadata.cancellation_reason,
			};
		};

		const routes = [
			{
				name: "void",
				endpoint: () => voidInvoice(rateLimiters),
				closedStatus: InvoiceStatus.VOID,
				cancellationReason: "invoice_voided",
			},
			{
				name: "mark_uncollectible",
				endpoint: () => markUncollectible(rateLimiters),
				closedStatus: InvoiceStatus.UNCOLLECTIBLE,
				cancellationReason: "invoice_marked_uncollectible",
			},
		];

		describe.each(routes)(
			"$name",
			({ endpoint, closedStatus, cancellationReason }) => {
				test.each([
					PaymentIntentStatus.PROCESSING,
					PaymentIntentStatus.REQUIRES_ACTION,
				])(
					"refuses with 409 while a payment is %s and leaves the invoice open",
					async (status) => {
						const { invoiceId, intentId } =
							await seedOpenInvoiceWithIntent(status);

						const failure = await failureOf(post(endpoint(), invoiceId));

						expect(failure).toBeInstanceOf(ApiError);
						if (!(failure instanceof ApiError)) {
							throw new Error(`Expected ApiError, got ${String(failure)}`);
						}
						expect(failure.errorCode).toBe("PAYMENT_IN_PROGRESS");
						expect(Number(failure.statusCode)).toBe(409);
						expect(await statusesOf(invoiceId, intentId)).toEqual({
							invoice: InvoiceStatus.OPEN,
							intent: status,
							cancellationReason: undefined,
						});
					},
				);

				test("cancels an unconfirmed payment intent with the invoice", async () => {
					const { invoiceId, intentId } = await seedOpenInvoiceWithIntent(
						PaymentIntentStatus.REQUIRES_CONFIRMATION,
					);
					emittedEvents.length = 0;

					const answer = await post(endpoint(), invoiceId);

					expect(answer.status).toBe(closedStatus);
					expect(await statusesOf(invoiceId, intentId)).toEqual({
						invoice: closedStatus,
						intent: PaymentIntentStatus.CANCELED,
						cancellationReason,
					});
					const canceled = emittedEvents.find(
						(event) => event.type === "payment_intent.canceled",
					);
					expect(canceled?.data?.resource?.id).toBe(intentId);
				});
			},
		);
	},
);
