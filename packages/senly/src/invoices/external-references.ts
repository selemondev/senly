import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { stripPrefix } from "@/core/db/utils";
import {
	type InvoiceExternalReferenceInput,
	invoiceExternalReferenceInputSchema,
	type InvoiceResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const setInvoiceExternalReference = async (
	ctx: PaymentContext,
	writer: { namespace: string; pluginId: string },
	invoiceId: string,
	input: InvoiceExternalReferenceInput,
): Promise<InvoiceResponse> => {
	const parsed = invoiceExternalReferenceInputSchema.safeParse(input);
	if (!parsed.success) {
		throw new ApiError(
			`Invalid external reference for invoice '${invoiceId}': ${parsed.error.issues
				.map(
					(issue) => `${issue.path.join(".") || "reference"} ${issue.message}`,
				)
				.join("; ")}`,
			"VALIDATION_ERROR",
			400,
		);
	}

	const { result, event } = await atomicStateChange(
		ctx.adapter,
		ctx.internalAdapter,
		{
			execute: async () => {
				const outcome = await ctx.internalAdapter.setInvoiceExternalReference(
					invoiceId,
					writer.namespace,
					parsed.data,
				);
				if (!outcome) {
					throw new ApiError(
						`No invoice found with id: '${invoiceId}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				return outcome;
			},
			event: ({ invoice, previous, changed }) =>
				changed
					? {
							type: EventsEnum.INVOICE_UPDATED,
							data: {
								invoice,
								previous_attributes: { external_references: previous },
							},
							object_type: "invoice",
							object_id: stripPrefix(invoice.id),
							api_version: ctx.version,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_UPDATED,
								invoice.id,
							),
						}
					: null,
			afterEvent: async ({ result: { invoice, previous }, event }) => {
				await ctx.internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "invoice",
					object_id: stripPrefix(invoice.id),
					changes: {
						before: { external_references: previous },
						after: { external_references: invoice.external_references },
					},
					api_version: event.api_version,
					metadata: { plugin: writer.pluginId },
				});
			},
		},
	);

	if (event) await enqueueWebhookDeliveriesForEvent(event, ctx);
	return result.invoice;
};
