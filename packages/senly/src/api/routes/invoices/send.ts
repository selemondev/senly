import { ApiError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { idempotencyKeyParameter, openapi } from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import type { RouteIdempotency } from "@/core/api/utils/route-idempotency";
import {
	claimRouteIdempotencyKey,
	findIdempotencyReplayForRoute,
} from "@/core/api/utils/route-idempotency";
import {
	createInvoiceSentEvent,
	enqueueInvoiceResendEmail,
	requireResendableInvoice,
} from "@/core/invoices/resend-email";
import type { InvoiceResponse } from "@/core/schemas";
import { invoiceRetrieveRequestSchema } from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const sendInvoice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/send",
		{
			method: "POST",
			operationId: "sendInvoice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceRetrieveRequestSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Send an invoice email again",
					tags: ["Invoices"],
					description:
						"Emails an OPEN invoice to its customer again, with the invoice number, the amount due and a payment link, and sends the invoice.sent event. DRAFT, PAID, VOID and UNCOLLECTIBLE invoices refuse the resend. " +
						"A retry with the same Idempotency-Key returns the first response and sends one email.",
					parameters: [idempotencyKeyParameter(true)],
					responses: {
						"200": {
							description: "The invoice email was queued",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/Invoice" },
								},
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid path parameter or Idempotency-Key",
							["IDEMPOTENCY_KEY_REQUIRED", "IDEMPOTENCY_KEY_TOO_LONG"],
						),
						"404": errorResponseOpenApi(404, "Invoice or customer not found", [
							"CUSTOMER_NOT_FOUND",
							"INVOICE_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"The invoice is not OPEN, or a request with this Idempotency-Key is in progress, expired or lost its lock",
							[
								"IDEMPOTENCY_IN_PROGRESS",
								"IDEMPOTENCY_OWNERSHIP_LOST",
								"IDEMPOTENCY_RECORD_EXPIRED",
								"INVOICE_ALREADY_PAID",
								"INVOICE_NOT_FINALIZED",
								"INVOICE_NOT_OPEN",
							],
						),
						"422": errorResponseOpenApi(
							422,
							"Idempotency key reused with a different request",
							["IDEMPOTENCY_KEY_REUSE"],
						),
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			let idempotency: RouteIdempotency<InvoiceResponse> | undefined;
			try {
				const idempotencyRequest = {
					scope: `invoice.send:${id}`,
					request: {},
				};
				const replay = await findIdempotencyReplayForRoute<InvoiceResponse>(
					ctx,
					idempotencyRequest,
				);
				if (replay) {
					return ctx.json(replay.body, { status: replay.status ?? 200 });
				}

				const invoice = await ctx.context.internalAdapter.findInvoiceById(id);
				if (!invoice) {
					throw new ApiError(
						`No invoice found with id: '${id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				requireResendableInvoice(invoice);

				idempotency = await claimRouteIdempotencyKey<InvoiceResponse>(
					ctx,
					idempotencyRequest,
				);
				if (idempotency.replay) {
					return ctx.json(idempotency.replay.body, {
						status: idempotency.replay.status ?? 200,
					});
				}

				const queues = ctx.context.internalQueues;
				if (!queues) {
					throw new ApiError(
						"Invoice payment queues are not configured",
						"SERVICE_UNAVAILABLE",
						503,
					);
				}
				await enqueueInvoiceResendEmail(
					ctx.context,
					ctx.context.internalAdapter,
					queues,
					invoice,
				);
				const event = await createInvoiceSentEvent(
					ctx.context.internalAdapter,
					invoice,
					{ apiVersion: ctx.context.version, requestId: ctx.context.requestId },
				);
				await idempotency.complete(invoice, 200);
				await runPostCommitEffects(ctx, { event, scope: "invoice.send" });
				return ctx.json(invoice, { status: 200 });
			} catch (error) {
				throw idempotency ? await idempotency.fail(error) : error;
			}
		},
	);
