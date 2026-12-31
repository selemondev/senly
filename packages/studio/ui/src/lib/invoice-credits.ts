import { DOMAIN_LIST_LIMIT_MAX } from "../../../src/lanes/domain/contract";
import type {
	InvoiceFull,
	CreditNoteSummary,
} from "../../../src/lanes/domain/contract";
import type { DomainClient } from "./domain-client";

export const invoiceCredits = async (
	client: Pick<DomainClient, "listCreditNotes">,
	invoice: Pick<InvoiceFull, "id" | "currency">,
	signal: AbortSignal,
): Promise<CreditNoteSummary[]> => {
	const notes: CreditNoteSummary[] = [];
	const seen = new Set<string>();
	let startingAfter: string | undefined;
	for (;;) {
		const page = await client.listCreditNotes(
			{
				invoice: invoice.id,
				limit: DOMAIN_LIST_LIMIT_MAX,
				startingAfter,
			},
			signal,
		);
		for (const note of page.data) {
			if (
				note.invoiceId !== invoice.id ||
				note.currency !== invoice.currency ||
				seen.has(note.id)
			) {
				throw new Error("Could not verify the invoice credit notes.");
			}
			seen.add(note.id);
			notes.push(note);
		}
		if (!page.hasMore) return notes;
		startingAfter = page.data.at(-1)?.id;
		if (!startingAfter) throw new Error("Missing the next credit note cursor.");
	}
};
