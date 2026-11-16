import { Button } from "@senly/ui/button";
import { Link } from "@tanstack/react-router";
import { Ban, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type {
	CreditNoteSummary,
	InvoiceFull,
	InvoiceLine,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { disabledActionLabel } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import { useCreditNoteList } from "../../lib/queries";
import {
	CREDIT_NOTE_OUTCOME_LABELS,
	CREDIT_NOTE_STATUS_LABELS,
	CREDIT_NOTE_STATUS_TONES,
	canVoidCreditNote,
	creditNoteAmount,
	creditNoteOutcomesFor,
} from "../credit-notes/format";
import { CreditNoteSheet, CreditNoteVoidDialog } from "../credit-notes/write";
import { useDomainClient } from "../customers/client";

const FILTER_LABELS = {
	status: CREDIT_NOTE_STATUS_LABELS,
	outcome: CREDIT_NOTE_OUTCOME_LABELS,
};

type Row = RelatedRow<"invoices.credit-notes">;

const COLUMNS: ReadonlyArray<DomainColumn<Row>> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
		required: true,
		title: (note) => note.id,
		cell: (note) => (
			<Link
				to="/credit-notes/$id"
				params={{ id: note.id }}
				className="domain-row-link"
			>
				<span className="domain-row-link__id" translate="no">
					{note.number}
				</span>
			</Link>
		),
	},
	{
		id: "outcome",
		header: "Settled as",
		kind: "text",
		priority: 2,
		cell: (note) => CREDIT_NOTE_OUTCOME_LABELS[note.outcome],
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: creditNoteAmount,
	},
	{
		id: "tax",
		header: "VAT",
		kind: "money",
		priority: 3,
		cell: (note) => formatMoney(note.tax, note.currency),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (note) => (
			<StatusCell>
				<StatusBadge tone={CREDIT_NOTE_STATUS_TONES[note.status]}>
					{CREDIT_NOTE_STATUS_LABELS[note.status]}
				</StatusBadge>
			</StatusCell>
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (note) => <TimeCell iso={note.createdAt} />,
	},
];

const SORTED_COLUMNS = withIdColumn(
	withSortKeys(COLUMNS, {
		amount: "amount",
		status: "status",
		created: "created",
	}),
	(note) => note.id,
);

export const InvoiceCreditNotesCard = ({
	invoice,
	lines,
	readOnly,
}: {
	invoice: InvoiceFull;
	lines: readonly InvoiceLine[];
	readOnly: string | null;
}): ReactElement => {
	const client = useDomainClient();
	const list = useCreditNoteList(client, {
		invoice: invoice.id,
		limit: DOMAIN_LIST_LIMIT_MAX,
	});
	const [issuing, setIssuing] = useState(false);
	const [voiding, setVoiding] = useState<{
		open: boolean;
		note: CreditNoteSummary | null;
	}>({ open: false, note: null });
	const outcomes = creditNoteOutcomesFor(invoice.status);

	const issue =
		outcomes.length === 0 ? null : (
			<Button
				variant="outline"
				size="sm"
				disabled={readOnly !== null}
				focusableWhenDisabled
				aria-label={
					readOnly === null
						? undefined
						: disabledActionLabel("Issue credit note", readOnly)
				}
				onClick={() => setIssuing(true)}
			>
				<Plus aria-hidden="true" data-icon="inline-start" />
				Issue credit note
			</Button>
		);

	const columns = useMemo<RelatedColumn<Row>[]>(
		() => [
			...SORTED_COLUMNS,
			{
				id: "actions",
				header: "Actions",
				hideHeader: true,
				kind: "text",
				priority: 1,
				required: true,
				className: "domain-cell--actions",
				cell: (note) => {
					if (!canVoidCreditNote(note, invoice.status)) return null;
					const name = `Void ${note.number}`;
					const label =
						readOnly === null ? name : disabledActionLabel(name, readOnly);
					return (
						<span className="domain-cell__actions">
							<Button
								variant="ghost"
								size="icon-sm"
								disabled={readOnly !== null}
								focusableWhenDisabled
								aria-label={label}
								title={label}
								onClick={() => setVoiding({ open: true, note })}
							>
								<Ban aria-hidden="true" />
							</Button>
						</span>
					);
				},
			},
		],
		[invoice.status, readOnly],
	);

	const notes = list.data?.data ?? [];

	return (
		<>
			<RelatedPagedTable
				relation="invoices.credit-notes"
				parentId={invoice.id}
				title="Credit notes"
				noun="credit notes"
				columns={columns}
				filterLabels={FILTER_LABELS}
				stickyLastColumn
				actions={issue}
			/>
			{outcomes.length === 0 ? null : (
				<CreditNoteSheet
					invoice={invoice}
					lines={lines}
					notes={list.data === undefined || list.data.hasMore ? null : notes}
					open={issuing}
					onOpenChange={setIssuing}
				/>
			)}
			{voiding.note === null ? null : (
				<CreditNoteVoidDialog
					note={voiding.note}
					open={voiding.open}
					onOpenChange={(open) =>
						setVoiding((current) => ({ ...current, open }))
					}
				/>
			)}
		</>
	);
};
