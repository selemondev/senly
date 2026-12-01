import { getRouteApi } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement } from "react";

import type { CreditNoteLine } from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type { DetailMenuItem } from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
	KeyFacts,
	MetadataCard,
	RawDataCard,
	RecordLink,
	RelatedRecords,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { EVENT_TABLE_COLUMNS } from "../../components/related-cards";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatMoney,
	REFUND_STATUS_TONES,
	toneOf,
} from "../../lib/domain-format";
import { sentenceCase } from "../../lib/domain-labels";
import { useCreditNote, useDownloadCreditNotePdf } from "../../lib/queries";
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
const TABLE = "credit_notes";

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 8 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Lines", rows: 2 },
		{ kind: "table", title: "Events", rows: 3 },
		{ kind: "json", title: "Raw data" },
	],
};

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
	const pdf = useDownloadCreditNotePdf(client, id);
	const downloadPdf = pdf.mutate;
	const [voiding, setVoiding] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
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
				notFound="unknown_credit_note"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { creditNote, refund, testClock, raw } = detail.data;
	const amount = creditNoteAmount(creditNote);
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const menu: DetailMenuItem[] = [openInDatabaseMenuItem({ table: TABLE, id })];
	if (canVoidCreditNote(creditNote, undefined)) {
		menu.push({
			id: "void",
			label: "Void credit note…",
			destructive: true,
			disabledReason: readOnly,
			onSelect: () => setVoiding(true),
		});
	}
	const lineRows: LineRow[] = creditNote.lines.map((line) => ({
		...line,
		id: line.invoiceLineId,
		currency: creditNote.currency,
	}));

	return (
		<DetailPage
			title={creditNote.number}
			section={SECTION}
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Credit note"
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
					]}
					createdAt={creditNote.createdAt}
					updatedAt={creditNote.updatedAt}
					testClock={testClock}
					id={creditNote.id}
					idSubject="credit note ID"
					actions={
						<DetailActions
							menuLabel="More credit note actions"
							secondary={[
								{
									id: "download_pdf",
									label: "Download PDF",
									icon: (
										<Download aria-hidden="true" data-icon="inline-start" />
									),
									pending: pdf.isPending,
									onSelect: () => downloadPdf(),
								},
							]}
							menu={menu}
						/>
					}
				/>
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Invoice",
								mono: true,
								value: (
									<RecordLink
										link={{
											to: "/invoices/$id",
											params: { id: creditNote.invoiceId },
										}}
										id={creditNote.invoiceId}
										label={creditNote.invoiceNumber}
									/>
								),
							},
							{
								label: "Customer",
								mono: creditNote.customerName === null,
								value: (
									<RecordLink
										link={{
											to: "/customers/$id",
											params: { id: creditNote.customerId },
										}}
										id={creditNote.customerId}
										label={creditNote.customerName}
									/>
								),
							},
							{
								label: "Credited to",
								value: CREDIT_NOTE_OUTCOME_LABELS[creditNote.outcome],
							},
							{
								label: "Reason",
								value: CREDIT_NOTE_REASON_LABELS[creditNote.reason],
							},
							{
								label: "VAT",
								value: formatMoney(creditNote.tax, creditNote.currency),
							},
							{
								label: "Refund",
								hideWhenNull: true,
								value:
									refund === null ? (
										creditNote.refundId
									) : (
										<span className="domain-field__inline">
											<span translate="no" title={refund.id}>
												{refund.id}
											</span>
											<StatusBadge
												tone={toneOf(REFUND_STATUS_TONES, refund.status)}
											>
												{sentenceCase(refund.status)}
											</StatusBadge>
										</span>
									),
								mono: refund === null,
							},
							{
								label: "Payment intent",
								hideWhenNull: true,
								value:
									refund === null ? null : (
										<RecordLink
											link={{
												to: "/payment-intents/$id",
												params: { id: refund.paymentIntentId },
											}}
											id={refund.paymentIntentId}
										/>
									),
							},
							{
								label: "Refund transaction",
								hideWhenNull: true,
								value:
									refund === null || refund.transactionId === null ? null : (
										<RecordLink
											link={{
												to: "/transactions/$id",
												params: { id: refund.transactionId },
											}}
											id={refund.transactionId}
										/>
									),
							},
							{
								label: "Voided",
								value: timeValue(creditNote.voidedAt),
								hideWhenNull: true,
							},
							{
								label: "Memo",
								value: creditNote.memo,
								hideWhenNull: true,
							},
						]}
					/>

					<MetadataCard metadata={creditNote.metadata} />
				</>
			}
			main={
				<>
					<RelatedRecords
						title="Lines"
						columns={LINE_COLUMNS}
						rows={lineRows}
						empty="No lines."
					/>

					<RelatedPagedTable
						relation="credit-notes.events"
						parentId={creditNote.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard table={TABLE} id={creditNote.id} record={raw} />

					{canVoidCreditNote(creditNote, undefined) ? (
						<CreditNoteVoidDialog
							note={creditNote}
							open={voiding}
							onOpenChange={setVoiding}
						/>
					) : null}
				</>
			}
		/>
	);
};
