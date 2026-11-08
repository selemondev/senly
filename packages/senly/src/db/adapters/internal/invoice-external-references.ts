import { currentClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import type {
	InvoiceExternalReference,
	InvoiceResponse as PublicInvoiceResponse,
} from "@/core/schemas";
import type { InternalAdapter, TestClockRef } from "@/core/types/context";
import type { DbInvoice } from "@/core/types/db/schema/db";

type InvoiceResponse = PublicInvoiceResponse & TestClockRef;

export interface InvoiceExternalReferenceDeps {
	ops: Pick<AdapterOperations, "findMany" | "update">;
	invoiceWithLines: (row: DbInvoice) => Promise<InvoiceResponse>;
}

const sameMetadata = (
	left: Record<string, string>,
	right: Record<string, string>,
): boolean => {
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => left[key] === right[key])
	);
};

export const createInvoiceExternalReferenceMethods = (
	deps: InvoiceExternalReferenceDeps,
): Pick<InternalAdapter, "setInvoiceExternalReference"> => {
	const { findMany, update } = deps.ops;

	return {
		setInvoiceExternalReference: async (invoiceId, namespace, input) => {
			const [row] = await findMany(
				"invoices",
				[{ field: "id", value: invoiceId }],
				{ limit: 1, lock: "update" },
			);
			if (!row) return null;

			// SAFETY: this column is only written below, always as a namespace-keyed reference map.
			const references = (row.external_references ?? {}) as Record<
				string,
				InvoiceExternalReference
			>;
			const previous = references[namespace];
			const next = {
				id: input.id === undefined ? (previous?.id ?? null) : input.id,
				url: input.url === undefined ? (previous?.url ?? null) : input.url,
				status: input.status,
				metadata: input.metadata ?? previous?.metadata ?? {},
			};

			if (
				previous &&
				previous.id === next.id &&
				previous.url === next.url &&
				previous.status === next.status &&
				sameMetadata(previous.metadata, next.metadata)
			) {
				return {
					invoice: await deps.invoiceWithLines(row),
					previous: references,
					changed: false,
				};
			}

			const updated = await update(
				"invoices",
				[{ field: "id", value: invoiceId }],
				{
					external_references: {
						...references,
						[namespace]: {
							...next,
							updated_at: Math.floor(currentClock().now().getTime() / 1000),
						},
					},
				},
			);
			if (!updated) return null;

			return {
				invoice: await deps.invoiceWithLines(updated),
				previous: references,
				changed: true,
			};
		},
	};
};
