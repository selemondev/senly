import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { Ban, Plus } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type {
	CreditNoteSummary,
	InvoiceFull,
	InvoiceLine,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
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
import { initialCreditNotesSearch } from "../credit-notes/search";
import { CreditNoteSheet, CreditNoteVoidDialog } from "../credit-notes/write";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";

const TITLE = "Credit notes";

const COLUMNS: ReadonlyArray<DomainColumn<CreditNoteSummary>> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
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

	const voidColumn: DomainColumn<CreditNoteSummary> = {
		id: "actions",
		header: "Actions",
		hideHeader: true,
		kind: "text",
		priority: 1,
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
	};

	const notes = list.data?.data ?? [];
	const voidable = notes.some((note) =>
		canVoidCreditNote(note, invoice.status),
	);

	return (
		<>
			{list.data === undefined ? (
				<Card className="domain-card" aria-busy={list.error === null}>
					<div className="domain-related__head">
						<h2 className="domain-card__title">{TITLE}</h2>
						{issue === null ? null : (
							<div className="domain-related__actions">{issue}</div>
						)}
					</div>
					{list.error === null ? (
						<div className="domain-skeleton-rows" aria-hidden="true">
							<Skeleton className="domain-line domain-line--row" />
							<Skeleton className="domain-line domain-line--row" />
						</div>
					) : (
						<DomainErrorPanel
							error={list.error}
							showBack={false}
							onRetry={() => void list.refetch()}
						/>
					)}
				</Card>
			) : (
				<RelatedCard
					title={TITLE}
					columns={voidable ? [...COLUMNS, voidColumn] : COLUMNS}
					rows={notes}
					empty="No credit notes for this invoice."
					limit={DOMAIN_LIST_LIMIT_MAX}
					busy={list.isFetching}
					stickyLastColumn={voidable}
					actions={issue}
					viewAll={
						<Link
							to="/credit-notes"
							search={{ ...initialCreditNotesSearch, invoice: invoice.id }}
							className="domain-field__link"
							aria-label="View all credit notes for this invoice"
						>
							View all
						</Link>
					}
				/>
			)}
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
