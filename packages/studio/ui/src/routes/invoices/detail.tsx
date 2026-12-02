import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { Fragment, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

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
	AttentionBanner,
	KeyFacts,
	MetadataCard,
	RawDataCard,
	RecordLink,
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
import {
	EVENT_TABLE_COLUMNS,
	PAYMENT_INTENT_TABLE_COLUMNS,
	RelatedCard,
	TRANSACTION_TABLE_COLUMNS,
} from "../../components/related-cards";
import {
	RelatedGroup,
	RelatedPagedTable,
} from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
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
import { invoiceActionsFor, invoiceHasPdf } from "./actions";
import type { InvoiceAction } from "./actions";
import { InvoiceCreditNotesCard } from "./credit-notes-card";
import {
	dueOrPaid,
	INVOICE_STATUS_LABELS,
	invoiceNumberLabel,
	invoicePastDue,
	invoiceTotalsRows,
} from "./format";
import {
	InvoiceCollectionCard,
	PAYMENT_INTENT_FILTER_LABELS,
	RECEIPT_TABLE_COLUMNS,
	TRANSACTION_FILTER_LABELS,
} from "./related";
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

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };
const ADD_LINE_HOTKEY: RawHotkeyChord = { key: "A" };

const COUNT = new Intl.NumberFormat();

export const INVOICE_STATUSES: Record<
	InvoiceStatus,
	{ label: string; tone: StatusTone }
> = {
	DRAFT: { label: INVOICE_STATUS_LABELS.DRAFT, tone: "neutral" },
	OPEN: { label: INVOICE_STATUS_LABELS.OPEN, tone: "info" },
	PAID: { label: INVOICE_STATUS_LABELS.PAID, tone: "positive" },
	VOID: { label: INVOICE_STATUS_LABELS.VOID, tone: "neutral" },
	UNCOLLECTIBLE: {
		label: INVOICE_STATUS_LABELS.UNCOLLECTIBLE,
		tone: "negative",
	},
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

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 6 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Lines", rows: 3 },
		{ kind: "table", title: "Payment intents", rows: 2 },
		{ kind: "table", title: "Receipts", rows: 1 },
		{ kind: "table", title: "Transactions", rows: 2 },
		{ kind: "table", title: "Credit notes", rows: 1 },
		{ kind: "table", title: "Events", rows: 3 },
		{ kind: "json", title: "Raw data" },
	],
};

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
				notFound="unknown_invoice"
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
		collection,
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

	return (
		<DetailPage
			title={invoiceNumberLabel(invoice)}
			section="Invoices"
			header={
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
			}
			attention={
				invoice.status === "OPEN" &&
				collection !== null &&
				collection.lastFailureCode !== null ? (
					<AttentionBanner tone="warning" title="Last payment prompt failed">
						{`Error ${collection.lastFailureCode}.`}
						{collection.promptsStopped ? " Prompts stopped." : null}
					</AttentionBanner>
				) : null
			}
			aside={
				<>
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
										periodLabel(
											invoice.periodStart,
											invoice.periodEnd,
											undefined,
										)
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
									invoice.billingReason === "THRESHOLD"
										? "Usage threshold"
										: null,
							},
							{ label: "Description", value: invoice.description },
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

					<MetadataCard metadata={metadata} />
				</>
			}
			main={
				<>
					<RelatedCard
						title="Lines"
						columns={lineColumns}
						rows={lineRows}
						stickyLastColumn={draft}
						empty="No lines."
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

					{invoice.externalReferences.length === 0 ? null : (
						<Card className="domain-card">
							<h2 className="domain-card__title">External references</h2>
							<FieldGrid>
								{invoice.externalReferences.map((reference) => (
									<Field
										key={reference.key}
										label={reference.key}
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

					<RelatedGroup>
						<RelatedPagedTable
							relation="invoices.payment-intents"
							parentId={invoice.id}
							title="Payment intents"
							noun="payment intents"
							columns={PAYMENT_INTENT_TABLE_COLUMNS}
							filterLabels={PAYMENT_INTENT_FILTER_LABELS}
						/>

						<RelatedPagedTable
							relation="invoices.receipts"
							parentId={invoice.id}
							title="Receipts"
							noun="receipts"
							columns={RECEIPT_TABLE_COLUMNS}
						/>

						<RelatedPagedTable
							relation="invoices.transactions"
							parentId={invoice.id}
							title="Transactions"
							noun="transactions"
							columns={TRANSACTION_TABLE_COLUMNS}
							filterLabels={TRANSACTION_FILTER_LABELS}
						/>
					</RelatedGroup>

					{invoice.status === "DRAFT" ? null : (
						<InvoiceCreditNotesCard
							invoice={invoice}
							lines={lines}
							readOnly={readOnly}
						/>
					)}

					<RelatedPagedTable
						relation="invoices.events"
						parentId={invoice.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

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
				</>
			}
		/>
	);
};
