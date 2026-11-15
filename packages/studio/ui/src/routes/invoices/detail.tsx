import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { Fragment, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../../src/lanes/domain/contract";
import type {
	InvoiceFull,
	InvoiceLine,
	InvoiceStatus,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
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
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import {
	PAYMENT_INTENT_COLUMNS,
	RelatedCard,
	TRANSACTION_COLUMNS,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { eventActivityRow } from "../../lib/detail-activity";
import {
	disabledActionLabel,
	physicalId,
	READ_ONLY_REASON,
} from "../../lib/detail-copy";
import {
	formatDate,
	formatMoney,
	handshakeTimeZone,
	shortId,
} from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import {
	useDownloadInvoicePdf,
	useInvoice,
	useSubscription,
} from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { invoiceActionsFor, invoiceHasPdf } from "./actions";
import type { InvoiceAction } from "./actions";
import { InvoiceCreditNotesCard } from "./credit-notes-card";
import {
	dueOrPaid,
	invoiceAwaitsPayment,
	invoiceNumberLabel,
	invoicePastDue,
	invoiceTotalsRows,
} from "./format";
import { InvoiceCollectionCard, InvoiceReceiptsCard } from "./related";
import { initialInvoicesSearch } from "./search";
import {
	InvoiceEditSheet,
	InvoiceFinalActionDialog,
	InvoiceLineRemoveDialog,
	InvoiceLineSheet,
} from "./write";
import type { FinalAction } from "./write";
import { COLLECTION_METHOD_LABELS } from "./write-form";

const route = getRouteApi("/invoices/$id");

const EDIT_HOTKEY: RawHotkey = { key: "E" };
const ADD_LINE_HOTKEY: RawHotkey = { key: "A" };

const COUNT = new Intl.NumberFormat();

export const INVOICE_STATUSES: Record<
	InvoiceStatus,
	{ label: string; tone: StatusTone }
> = {
	DRAFT: { label: "Draft", tone: "neutral" },
	OPEN: { label: "Open", tone: "info" },
	PAID: { label: "Paid", tone: "positive" },
	VOID: { label: "Void", tone: "neutral" },
	UNCOLLECTIBLE: { label: "Uncollectible", tone: "negative" },
};

export const invoiceBadge = (
	status: InvoiceStatus,
	dueDate: string | null,
	now: Date,
): { label: string; tone: StatusTone } =>
	invoicePastDue({ status, dueDate }, now)
		? { label: "Past due", tone: "warning" }
		: INVOICE_STATUSES[status];

export const InvoiceStatusBadge = ({
	status,
	dueDate,
}: {
	status: InvoiceStatus;
	dueDate: string | null;
}): ReactElement => {
	const badge = invoiceBadge(status, dueDate, new Date());
	return <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>;
};

const InvoiceDueStamp = ({
	invoice,
}: {
	invoice: InvoiceFull;
}): ReactElement | null => {
	const stamp = dueOrPaid(invoice);
	return stamp === null ? null : (
		<DetailStamp>
			<TimeCell iso={stamp.at} format="date" prefix={stamp.prefix} />
		</DetailStamp>
	);
};

type LineRow = InvoiceLine & { currency: string };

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
		id: "price",
		header: "Price",
		kind: "id",
		priority: 3,
		cell: (line) =>
			line.priceId === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<Link
					to="/prices/$id"
					params={{ id: line.priceId }}
					className="domain-row-link"
					title={`Open ${line.priceId}`}
				>
					<span className="domain-row-link__id" translate="no">
						{shortId(line.priceId)}
					</span>
				</Link>
			),
	},
	{
		id: "quantity",
		header: "Quantity",
		kind: "count",
		priority: 2,
		cell: (line) => COUNT.format(line.quantity),
	},
	{
		id: "unit",
		header: "Unit amount",
		kind: "money",
		priority: 3,
		cell: (line) => formatMoney(line.unitAmount, line.currency),
	},
	{
		id: "vat",
		header: "VAT",
		kind: "money",
		priority: 3,
		cell: (line) => formatMoney(line.taxAmount, line.currency),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (line) => formatMoney(line.amount, line.currency),
	},
];

const lineActionsColumn = ({
	readOnly,
	onEdit,
	onRemove,
}: {
	readOnly: string | null;
	onEdit: (line: InvoiceLine) => void;
	onRemove: (line: InvoiceLine) => void;
}): DomainColumn<LineRow> => {
	const rowLabel = (action: string, line: InvoiceLine): string => {
		const name = `${action} "${line.description}"`;
		return readOnly === null ? name : disabledActionLabel(name, readOnly);
	};
	return {
		id: "actions",
		header: "Actions",
		hideHeader: true,
		kind: "text",
		priority: 1,
		className: "domain-cell--actions",
		cell: (line) => (
			<span className="domain-cell__actions">
				<Button
					variant="ghost"
					size="icon-sm"
					disabled={readOnly !== null}
					focusableWhenDisabled
					aria-label={rowLabel("Edit", line)}
					title={rowLabel("Edit", line)}
					onClick={() => onEdit(line)}
				>
					<Pencil aria-hidden="true" />
				</Button>
				<Button
					variant="ghost"
					size="icon-sm"
					disabled={readOnly !== null}
					focusableWhenDisabled
					aria-label={rowLabel("Remove", line)}
					title={rowLabel("Remove", line)}
					onClick={() => onRemove(line)}
				>
					<Trash2 aria-hidden="true" />
				</Button>
			</span>
		),
	};
};

const periodLabel = (
	start: string | null,
	end: string | null,
	timeZone: string | undefined,
): string | null =>
	start === null && end === null
		? null
		: `${formatDate(start, timeZone)}–${formatDate(end, timeZone)}`;

const SubscriptionPeriodValue = ({
	subscriptionId,
	start,
	end,
}: {
	subscriptionId: string;
	start: string | null;
	end: string | null;
}): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const subscription = useSubscription(client, subscriptionId);
	const timeZone =
		subscription.data?.subscription.billingTimeZone ??
		(subscription.error === null ? undefined : handshakeTimeZone(handshake));
	return timeZone === undefined ? (
		<Skeleton className="domain-line" />
	) : (
		<span title={timeZone}>{periodLabel(start, end, timeZone)}</span>
	);
};

const invoiceStatusReason = (
	invoice: InvoiceFull,
	now: Date,
): { text: string; tone: StatusTone } | null => {
	const unpaid = formatMoney(invoice.amountDue, invoice.currency);
	switch (invoice.status) {
		case "DRAFT":
			return {
				text: "Not finalized; no M-PESA prompt is sent until it is finalized.",
				tone: "neutral",
			};
		case "OPEN":
			if (invoicePastDue(invoice, now)) {
				return {
					text: `Past due since ${formatDate(invoice.dueDate)}; ${unpaid} unpaid.`,
					tone: "warning",
				};
			}
			return {
				text:
					invoice.dueDate === null
						? `${unpaid} unpaid.`
						: `Due ${formatDate(invoice.dueDate)}; ${unpaid} unpaid.`,
				tone: "info",
			};
		case "PAID":
			return {
				text: `Paid ${formatDate(invoice.paidAt)}.`,
				tone: "positive",
			};
		case "VOID":
			return {
				text: `Voided ${formatDate(invoice.voidedAt)}.`,
				tone: "neutral",
			};
		case "UNCOLLECTIBLE":
			return {
				text: `Marked uncollectible ${formatDate(invoice.markedUncollectibleAt)}.`,
				tone: "negative",
			};
	}
};

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Lines", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 2 },
	{ kind: "table", title: "Receipts", rows: 1 },
	{ kind: "table", title: "Transactions", rows: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
	{ kind: "json", title: "Raw data" },
];

type LineTarget = { open: boolean; line: InvoiceLine | null };

export const InvoiceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useInvoice(client, id);
	const pdf = useDownloadInvoicePdf(client, id);
	const downloadPdf = pdf.mutate;
	const [editing, setEditing] = useState(false);
	const [lineSheet, setLineSheet] = useState<LineTarget>({
		open: false,
		line: null,
	});
	const [removing, setRemoving] = useState<LineTarget>({
		open: false,
		line: null,
	});
	const [finalAction, setFinalAction] = useState<{
		open: boolean;
		action: FinalAction;
	}>({ open: false, action: "void" });
	const heading = useRef<HTMLHeadingElement>(null);

	const loaded = detail.error === null ? detail.data : undefined;
	const status = loaded?.invoice.status;
	const lineCount = loaded?.lines.length ?? 0;
	const finalizedAt = loaded?.invoice.finalizedAt ?? null;
	const actions = useMemo<StudioAction[]>(() => {
		if (status === undefined) return [];
		const pageActions: StudioAction[] = [];
		if (invoiceHasPdf({ finalizedAt })) {
			pageActions.push({
				id: "invoice.download_pdf",
				label: "Download invoice PDF",
				group: "This page",
				keywords: ["pdf", "export", "print", "save"],
				run: () => downloadPdf(),
			});
		}
		if (handshake.readOnly) return pageActions;
		for (const offer of invoiceActionsFor(status, lineCount)) {
			switch (offer.action) {
				case "edit":
					pageActions.push({
						id: "invoice.edit",
						label: "Edit invoice",
						group: "This page",
						hotkey: EDIT_HOTKEY,
						keywords: ["update", "change", "draft"],
						run: () => setEditing(true),
					});
					break;
				case "add_line":
					pageActions.push({
						id: "invoice.add_line",
						label: "Add line",
						group: "This page",
						hotkey: ADD_LINE_HOTKEY,
						keywords: ["item", "new", "create"],
						run: () => setLineSheet({ open: true, line: null }),
					});
					break;
				case "finalize":
					if (offer.disabledReason === null) {
						pageActions.push({
							id: "invoice.finalize",
							label: "Finalize invoice",
							group: "This page",
							keywords: ["issue", "open", "send"],
							run: () => setFinalAction({ open: true, action: "finalize" }),
						});
					}
					break;
				case "void":
					pageActions.push({
						id: "invoice.void",
						label: "Void invoice…",
						group: "This page",
						keywords: ["cancel"],
						run: () => setFinalAction({ open: true, action: "void" }),
					});
					break;
				case "mark_uncollectible":
					pageActions.push({
						id: "invoice.mark_uncollectible",
						label: "Mark invoice uncollectible…",
						group: "This page",
						keywords: ["bad debt", "write off"],
						run: () =>
							setFinalAction({ open: true, action: "mark_uncollectible" }),
					});
					break;
			}
		}
		return pageActions;
	}, [status, lineCount, finalizedAt, handshake.readOnly, downloadPdf]);
	useRegisterActions(actions);
	useOpenInDatabaseAction({
		table: "invoices",
		id,
		enabled: status !== undefined,
	});

	const back = (
		<DetailBackLink to="/invoices" search={initialInvoicesSearch}>
			Invoices
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Invoices"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		invoice,
		lines,
		paymentIntents,
		timeline,
		collection,
		transactions,
		receipts,
		metadata,
		updatedAt,
		testClock,
		raw,
	} = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const offers = invoiceActionsFor(invoice.status, lines.length);
	const offer = (action: InvoiceAction) =>
		offers.find((entry) => entry.action === action);
	const finalizeOffer = offer("finalize");
	const draft = offer("add_line") !== undefined;
	const primary: DetailAction | undefined =
		finalizeOffer === undefined
			? undefined
			: {
					id: "finalize",
					label: "Finalize invoice",
					disabledReason: readOnly ?? finalizeOffer.disabledReason,
					onSelect: () => setFinalAction({ open: true, action: "finalize" }),
				};
	const secondary: DetailAction[] = invoiceHasPdf(invoice)
		? [
				{
					id: "download_pdf",
					label: "Download PDF",
					icon: <Download aria-hidden="true" data-icon="inline-start" />,
					pending: pdf.isPending,
					onSelect: () => downloadPdf(),
				},
			]
		: [];
	const menu: DetailMenuItem[] = [];
	if (offer("edit") !== undefined) {
		menu.push({
			id: "edit",
			label: "Edit invoice",
			disabledReason: readOnly,
			onSelect: () => setEditing(true),
		});
	}
	menu.push(openInDatabaseMenuItem({ table: "invoices", id: invoice.id }));
	if (offer("void") !== undefined) {
		menu.push({
			id: "void",
			label: "Void invoice…",
			destructive: true,
			disabledReason: readOnly,
			onSelect: () => setFinalAction({ open: true, action: "void" }),
		});
	}
	if (offer("mark_uncollectible") !== undefined) {
		menu.push({
			id: "mark_uncollectible",
			label: "Mark uncollectible…",
			destructive: true,
			disabledReason: readOnly,
			onSelect: () =>
				setFinalAction({ open: true, action: "mark_uncollectible" }),
		});
	}
	const lineRows: LineRow[] = lines.map((line) => ({
		...line,
		currency: invoice.currency,
	}));
	const lineColumns = draft
		? [
				...LINE_COLUMNS,
				lineActionsColumn({
					readOnly,
					onEdit: (line) => setLineSheet({ open: true, line }),
					onRemove: (line) => setRemoving({ open: true, line }),
				}),
			]
		: LINE_COLUMNS;
	const settled = !invoiceAwaitsPayment(invoice.status);

	return (
		<DetailPage title={invoiceNumberLabel(invoice)} section="Invoices">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Invoice"
				title={formatMoney(invoice.total, invoice.currency)}
				kind="money"
				status={
					<InvoiceStatusBadge
						status={invoice.status}
						dueDate={invoice.dueDate}
					/>
				}
				statusReason={invoiceStatusReason(invoice, new Date())}
				createdAt={invoice.createdAt}
				updatedAt={updatedAt}
				testClock={testClock}
				meta={[
					<DetailStamp key="number">
						<span translate="no">{invoiceNumberLabel(invoice)}</span>
					</DetailStamp>,
					<InvoiceDueStamp key="due" invoice={invoice} />,
				]}
				id={invoice.id}
				idSubject="invoice ID"
				actions={
					<DetailActions
						menuLabel="More invoice actions"
						primary={primary}
						secondary={secondary}
						menu={menu}
					/>
				}
			/>
			{invoice.status === "OPEN" &&
			collection !== null &&
			collection.lastFailureCode !== null ? (
				<AttentionBanner tone="warning" title="Last M-PESA prompt failed">
					{`Error ${collection.lastFailureCode}. `}
					{collection.promptsStopped
						? "Prompts are stopped."
						: collection.nextPromptAt === null
							? "No further prompt is scheduled."
							: "The next prompt is listed under Collection."}
				</AttentionBanner>
			) : null}

			<KeyFacts
				facts={[
					{
						label: "Customer",
						mono: invoice.customerName === null,
						value: (
							<RecordLink
								link={{
									to: "/customers/$id",
									params: { id: invoice.customerId },
								}}
								id={invoice.customerId}
								label={invoice.customerName}
							/>
						),
					},
					{
						label: "Subscription",
						hideWhenNull: true,
						value:
							invoice.subscriptionId === null ? null : (
								<RecordLink
									link={{
										to: "/subscriptions/$id",
										params: { id: invoice.subscriptionId },
									}}
									id={invoice.subscriptionId}
								/>
							),
					},
					{
						label: "Collection method",
						value: COLLECTION_METHOD_LABELS[invoice.collectionMethod],
					},
					{
						label: "Due date",
						value:
							invoice.dueDate === null ? null : (
								<TimeCell iso={invoice.dueDate} format="date" />
							),
					},
					{
						label: "Days until due",
						hideWhenNull: true,
						value:
							invoice.daysUntilDue === null
								? null
								: COUNT.format(invoice.daysUntilDue),
					},
					{
						label: "Amount paid",
						hideWhenNull: true,
						value:
							invoice.amountPaid > 0
								? formatMoney(invoice.amountPaid, invoice.currency)
								: null,
					},
					{
						label: "Amount remaining",
						hideWhenNull: true,
						value:
							invoice.amountPaid > 0 && invoice.amountDue > 0
								? formatMoney(invoice.amountDue, invoice.currency)
								: null,
					},
					{
						label: "Period",
						value:
							invoice.subscriptionId === null ? (
								periodLabel(invoice.periodStart, invoice.periodEnd, undefined)
							) : (
								<SubscriptionPeriodValue
									subscriptionId={invoice.subscriptionId}
									start={invoice.periodStart}
									end={invoice.periodEnd}
								/>
							),
					},
					{
						label: "Billing reason",
						hideWhenNull: true,
						value:
							invoice.billingReason === "THRESHOLD" ? "Usage threshold" : null,
					},
					{ label: "Description", span: "full", value: invoice.description },
					{
						label: "Finalized",
						hideWhenNull: true,
						value: timeValue(invoice.finalizedAt),
					},
					{
						label: "Paid at",
						hideWhenNull: true,
						value: timeValue(invoice.paidAt),
					},
					{
						label: "Voided",
						hideWhenNull: true,
						value: timeValue(invoice.voidedAt),
					},
					{
						label: "Marked uncollectible",
						hideWhenNull: true,
						value: timeValue(invoice.markedUncollectibleAt),
					},
				]}
			/>
			{invoice.externalReferences.length === 0 ? null : (
				<Card className="domain-card">
					<h2 className="domain-card__title">External references</h2>
					<FieldGrid>
						{invoice.externalReferences.map((reference) => (
							<Field
								key={reference.key}
								label={reference.key}
								span="full"
								value={
									<span>
										{reference.status}
										{reference.id === null ? null : (
											<>
												{" · "}
												<span translate="no">{reference.id}</span>
											</>
										)}
										{reference.url === null ? null : (
											<>
												{" · "}
												<a
													href={reference.url}
													target="_blank"
													rel="noopener noreferrer"
												>
													Verify
												</a>
											</>
										)}
										{" · "}
										{timeValue(reference.updatedAt)}
									</span>
								}
							/>
						))}
					</FieldGrid>
				</Card>
			)}

			<RelatedCard
				title="Lines"
				columns={lineColumns}
				rows={lineRows}
				stickyLastColumn={draft}
				empty={
					draft
						? "No lines yet. A draft needs at least one line before it can be finalized."
						: "This invoice has no lines."
				}
				actions={
					draft ? (
						<Button
							variant="outline"
							size="sm"
							disabled={readOnly !== null}
							focusableWhenDisabled
							aria-label={
								readOnly === null
									? undefined
									: disabledActionLabel("Add line", readOnly)
							}
							onClick={() => setLineSheet({ open: true, line: null })}
						>
							<Plus aria-hidden="true" data-icon="inline-start" />
							Add line
						</Button>
					) : undefined
				}
				footer={
					lines.length === 0 ? undefined : (
						<dl className="domain-totals">
							{invoiceTotalsRows(invoice).map((row) => (
								<Fragment key={row.label}>
									<dt data-emphasis={row.emphasis} data-rule={row.rule}>
										{row.label}
									</dt>
									<dd data-emphasis={row.emphasis} data-rule={row.rule}>
										{row.value}
									</dd>
								</Fragment>
							))}
						</dl>
					)
				}
			/>
			{collection === null ? null : (
				<InvoiceCollectionCard
					collection={collection}
					intents={paymentIntents}
				/>
			)}
			<RelatedRecords
				title="Payment intents"
				columns={PAYMENT_INTENT_COLUMNS}
				rows={paymentIntents}
				limit={DETAIL_RELATED_LIMIT}
				empty={
					settled
						? "No payment intents for this invoice."
						: "No M-PESA prompt has been sent for this invoice yet. The first prompt creates a payment intent."
				}
			/>
			<InvoiceReceiptsCard receipts={receipts} />
			<RelatedRecords
				title="Transactions"
				columns={TRANSACTION_COLUMNS}
				rows={transactions}
				limit={DETAIL_RELATED_LIMIT}
				empty="No transactions for this invoice yet. Completed M-PESA payments and refunds appear here."
			/>
			{invoice.status === "DRAFT" ? null : (
				<InvoiceCreditNotesCard
					invoice={invoice}
					lines={lines}
					readOnly={readOnly}
				/>
			)}
			<ActivityCard
				record="invoice"
				rows={timeline.map((event) => eventActivityRow(event))}
				viewAll={{
					link: {
						to: "/events",
						search: {
							...initialEventsSearch,
							objectType: "invoice",
							objectId: physicalId(invoice.id),
						},
					},
					subject: "timeline events",
				}}
			/>
			<MetadataCard metadata={metadata} />
			<RawDataCard record={raw} table="invoices" id={invoice.id} />

			<InvoiceEditSheet
				invoice={invoice}
				open={editing}
				onOpenChange={setEditing}
			/>
			<InvoiceLineSheet
				invoice={invoice}
				line={lineSheet.line}
				open={lineSheet.open}
				onOpenChange={(open) =>
					setLineSheet((current) => ({ ...current, open }))
				}
			/>
			{removing.line === null ? null : (
				<InvoiceLineRemoveDialog
					invoice={invoice}
					line={removing.line}
					open={removing.open}
					onOpenChange={(open) =>
						setRemoving((current) => ({ ...current, open }))
					}
				/>
			)}
			<InvoiceFinalActionDialog
				invoice={invoice}
				action={finalAction.action}
				landing={heading}
				open={finalAction.open}
				onOpenChange={(open) =>
					setFinalAction((current) => ({ ...current, open }))
				}
			/>
		</DetailPage>
	);
};
