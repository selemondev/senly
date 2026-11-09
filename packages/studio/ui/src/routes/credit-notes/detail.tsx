import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { CreditNoteLine } from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type { DetailMenuItem } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatMoney,
	REFUND_STATUS_TONES,
	shortId,
	toneOf,
} from "../../lib/domain-format";
import { sentenceCase } from "../../lib/domain-labels";
import { useCreditNote } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import {
	CREDIT_NOTE_OUTCOME_LABELS,
	CREDIT_NOTE_REASON_LABELS,
	CREDIT_NOTE_STATUS_LABELS,
	CREDIT_NOTE_STATUS_TONES,
	canVoidCreditNote,
	creditNoteAmount,
} from "./format";
import { initialCreditNotesSearch } from "./search";
import { CreditNoteVoidDialog } from "./write";

const route = getRouteApi("/credit-notes/$id");

const SECTION = "Credit notes";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Lines", rows: 2 },
];

type LineRow = CreditNoteLine & { id: string; currency: string };

const LINE_COLUMNS: ReadonlyArray<DomainColumn<LineRow>> = [
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 1,
		title: (line) => line.description,
		cell: (line) => (
			<span className="domain-cell__clip">{line.description}</span>
		),
	},
	{
		id: "line",
		header: "Invoice line",
		kind: "id",
		priority: 3,
		cell: (line) => <span translate="no">{line.invoiceLineId}</span>,
	},
	{
		id: "vat",
		header: "VAT",
		kind: "money",
		priority: 2,
		cell: (line) => formatMoney(line.tax, line.currency),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (line) => formatMoney(line.amount, line.currency),
	},
];

export const CreditNoteDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useCreditNote(client, id);
	const [voiding, setVoiding] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const back = (
		<DetailBackLink to="/credit-notes" search={initialCreditNotesSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { creditNote, refund } = detail.data;
	const amount = creditNoteAmount(creditNote);
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const menu: DetailMenuItem[] = canVoidCreditNote(creditNote, undefined)
		? [
				{
					id: "void",
					label: "Void credit note…",
					destructive: true,
					disabledReason: readOnly,
					onSelect: () => setVoiding(true),
				},
			]
		: [];
	const lineRows: LineRow[] = creditNote.lines.map((line) => ({
		...line,
		id: line.invoiceLineId,
		currency: creditNote.currency,
	}));

	return (
		<DetailPage title={creditNote.number} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={amount}
				kind="money"
				status={
					<StatusBadge tone={CREDIT_NOTE_STATUS_TONES[creditNote.status]}>
						{CREDIT_NOTE_STATUS_LABELS[creditNote.status]}
					</StatusBadge>
				}
				meta={[
					<DetailStamp key="number">
						<span translate="no">{creditNote.number}</span>
					</DetailStamp>,
					<DetailStamp key="outcome">
						{CREDIT_NOTE_OUTCOME_LABELS[creditNote.outcome]}
					</DetailStamp>,
					<CreatedStamp key="created" iso={creditNote.createdAt} />,
				]}
				id={creditNote.id}
				idSubject="credit note ID"
				actions={
					menu.length === 0 ? undefined : (
						<DetailActions menuLabel="More credit note actions" menu={menu} />
					)
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Invoice"
						mono
						value={
							<Link
								className="domain-field__link"
								to="/invoices/$id"
								params={{ id: creditNote.invoiceId }}
								title={creditNote.invoiceId}
							>
								{creditNote.invoiceNumber ?? shortId(creditNote.invoiceId)}
							</Link>
						}
					/>
					<Field
						label="Customer"
						mono={creditNote.customerName === null}
						value={
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: creditNote.customerId }}
								title={creditNote.customerId}
							>
								{creditNote.customerName ?? shortId(creditNote.customerId)}
							</Link>
						}
					/>
					<Field
						label="Outcome"
						value={CREDIT_NOTE_OUTCOME_LABELS[creditNote.outcome]}
					/>
					<Field
						label="Reason"
						value={CREDIT_NOTE_REASON_LABELS[creditNote.reason]}
					/>
					<Field
						label="VAT"
						value={formatMoney(creditNote.tax, creditNote.currency)}
					/>
					<Field
						label="Refund"
						mono
						hideWhenNull
						value={
							refund === null ? (
								creditNote.refundId
							) : (
								<Link
									className="domain-field__link"
									to="/payment-intents/$id"
									params={{ id: refund.paymentIntentId }}
									title={`${refund.id} · ${refund.paymentIntentId}`}
								>
									{shortId(refund.id)}
								</Link>
							)
						}
					/>
					<Field
						label="Refund status"
						hideWhenNull
						value={
							refund === null ? null : (
								<StatusBadge tone={toneOf(REFUND_STATUS_TONES, refund.status)}>
									{sentenceCase(refund.status)}
								</StatusBadge>
							)
						}
					/>
					<Field
						label="Memo"
						span="full"
						value={creditNote.memo}
						hideWhenNull
					/>
					<Field
						label="Voided"
						value={timeValue(creditNote.voidedAt)}
						hideWhenNull
					/>
					<Field label="Updated" value={timeValue(creditNote.updatedAt)} />
				</FieldGrid>
			</Card>

			<RelatedCard
				title="Lines"
				columns={LINE_COLUMNS}
				rows={lineRows}
				empty={`Credits ${amount} on the invoice as a whole.`}
			/>

			<JsonCard
				title="Raw data"
				sections={[{ label: "Metadata", value: creditNote.metadata }]}
			/>

			{menu.length === 0 ? null : (
				<CreditNoteVoidDialog
					note={creditNote}
					open={voiding}
					onOpenChange={setVoiding}
				/>
			)}
		</DetailPage>
	);
};
