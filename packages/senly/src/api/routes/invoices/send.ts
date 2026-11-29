import { createHash } from "node:crypto";

import { ApiError, IdempotencyKeyRequiredError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { idempotencyKeyParameter, openapi } from "@/core/api/utils/openapi";
import { errorResponseOpenApi } from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import type { RouteIdempotencyReplay } from "@/core/api/utils/route-idempotency";
import {
	claimRouteIdempotencyKey,
	findIdempotencyReplayForRoute,
} from "@/core/api/utils/route-idempotency";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { readIdempotencyKey } from "@/core/idempotency";
import {
	createInvoiceSentEvent,
	enqueueInvoiceResendEmail,
	requireResendableInvoice,
} from "@/core/invoices/resend-email";
import type { InvoiceResponse } from "@/core/schemas";
import { invoiceRetrieveRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

type SendInvoiceContext = {
	context: PaymentContext & { requestId?: string };
	getHeader: (name: string) => string | null | undefined;
	request?: Request;
};

export const sendInvoiceOnce = async (
	ctx: SendInvoiceContext,
	invoiceId: string,
): Promise<RouteIdempotencyReplay<InvoiceResponse>> => {
	const idempotencyRequest = {
		scope: `invoice.send:${invoiceId}`,
		request: {},
	};
	const key = readIdempotencyKey(ctx);
	if (!key) throw new IdempotencyKeyRequiredError(idempotencyRequest.scope);
	const replay = await findIdempotencyReplayForRoute<InvoiceResponse>(
		ctx,
		idempotencyRequest,
	);
	if (replay) return replay;

	const invoice = await ctx.context.internalAdapter.findInvoiceById(invoiceId);
	if (!invoice) {
		throw new ApiError(
			`No invoice found with id: '${invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}
	requireResendableInvoice(invoice);

	const idempotency = await claimRouteIdempotencyKey<InvoiceResponse>(
		ctx,
		idempotencyRequest,
	);
	if (idempotency.replay) return idempotency.replay;

	try {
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
			`email-invoice-sent-${stripPrefix(invoice.id)}-${createHash("sha256").update(key).digest("hex")}`,
		);
		const event = await runWithTransaction(
			ctx.context.adapter,
			async () => {
				const sent = await createInvoiceSentEvent(
					ctx.context.internalAdapter,
					invoice,
					{
						apiVersion: ctx.context.version,
						requestId: ctx.context.requestId,
					},
				);
				await idempotency.complete(invoice, 200);
				return sent;
			},
			{ requireTransaction: true },
		);
		await runPostCommitEffects(ctx, { event, scope: "invoice.send" });
		return { body: invoice, status: 200 };
	} catch (error) {
		throw await idempotency.fail(error);
	}
};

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
			const sent = await sendInvoiceOnce(ctx, ctx.params.id);
			return ctx.json(sent.body, { status: sent.status ?? 200 });
		},
	);
