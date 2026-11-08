import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { Fragment, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	InvoiceCollection,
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
import {
	PaymentIntentsCard,
	RelatedCard,
	TimelineCard,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import {
	disabledActionLabel,
	physicalId,
	READ_ONLY_REASON,
} from "../../lib/detail-copy";
import {
	formatDate,
	formatMoney,
	handshakeTimeZone,
	isPastDue,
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
	attemptOf,
	formatZonedTime,
	invoiceNumberLabel,
	invoiceTotalsRows,
} from "./format";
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
	status === "OPEN" && isPastDue(dueDate, now)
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
	if (invoice.status === "PAID" && invoice.paidAt !== null) {
		return (
			<DetailStamp>
				<TimeCell iso={invoice.paidAt} format="date" prefix="Paid" />
			</DetailStamp>
		);
	}
	if (
		(invoice.status === "DRAFT" || invoice.status === "OPEN") &&
		invoice.dueDate !== null
	) {
		return (
			<DetailStamp>
				<TimeCell iso={invoice.dueDate} format="date" prefix="Due" />
			</DetailStamp>
		);
	}
	return null;
};

export const ZonedTime = ({
	iso,
	zone,
}: {
	iso: string;
	zone: string;
}): ReactElement => (
	<time dateTime={iso} title={`${zone} · ${iso}`}>
		{formatZonedTime(iso, zone)}
	</time>
);

const nextPromptValue = (
	collection: InvoiceCollection,
): ReactElement | string | null => {
	if (collection.promptsStopped) return "Prompts stopped";
	if (collection.attemptCount >= collection.maxAttempts) {
		return "No prompts left";
	}
	return collection.nextPromptAt === null ? null : (
		<ZonedTime iso={collection.nextPromptAt} zone={collection.timeZone} />
	);
};

const InvoiceCollectionCard = ({
	collection,
}: {
	collection: InvoiceCollection;
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">Collection</h2>
		<FieldGrid>
			<Field
				label="Attempts"
				value={attemptOf(collection.attemptCount, collection.maxAttempts)}
			/>
			<Field label="Last failure" mono value={collection.lastFailureCode} />
			<Field label="Next prompt" value={nextPromptValue(collection)} />
			<Field
				label="Ends unpaid by"
				hideWhenNull
				value={
					collection.endsUnpaidBy === null ? null : (
						<ZonedTime
							iso={collection.endsUnpaidBy}
							zone={collection.timeZone}
						/>
					)
				}
			/>
			<Field label="Time zone" mono value={collection.timeZone} />
			<Field
				label="Planned prompts"
				span="full"
				hideWhenNull
				value={
					collection.plannedPrompts.length === 0 ? null : (
						<ol className="domain-field__list">
							{collection.plannedPrompts.map((iso, index) => (
								<li key={iso}>
									{`Attempt ${COUNT.format(
										collection.attemptCount + index + 1,
									)} · `}
									<ZonedTime iso={iso} zone={collection.timeZone} />
								</li>
							))}
						</ol>
					)
				}
			/>
		</FieldGrid>
	</Card>
);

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

const SubscriptionPeriodField = ({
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
	return (
		<Field
			label="Period"
			value={
				timeZone === undefined ? (
					<Skeleton className="domain-line" />
				) : (
					periodLabel(start, end, timeZone)
				)
			}
			title={timeZone}
		/>
	);
};

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Lines", rows: 3 },
	{ kind: "table", title: "Payment intents", rows: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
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

	const { invoice, lines, paymentIntents, timeline, collection } = detail.data;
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
	const settled =
		invoice.status === "PAID" ||
		invoice.status === "VOID" ||
		invoice.status === "UNCOLLECTIBLE";

	return (
		<DetailPage title={invoiceNumberLabel(invoice)} section="Invoices">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={formatMoney(invoice.total, invoice.currency)}
				kind="money"
				status={
					<InvoiceStatusBadge
						status={invoice.status}
						dueDate={invoice.dueDate}
					/>
				}
				meta={[
					<DetailStamp key="number">
						<span translate="no">{invoiceNumberLabel(invoice)}</span>
					</DetailStamp>,
					<InvoiceDueStamp key="due" invoice={invoice} />,
					<CreatedStamp key="created" iso={invoice.createdAt} />,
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

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Customer"
						mono={invoice.customerName === null}
						value={
							<Link
								className="domain-field__link"
								to="/customers/$id"
								params={{ id: invoice.customerId }}
								title={invoice.customerId}
							>
								{invoice.customerName ?? shortId(invoice.customerId)}
							</Link>
						}
					/>
					<Field
						label="Collection method"
						value={COLLECTION_METHOD_LABELS[invoice.collectionMethod]}
					/>
					<Field
						label="Due date"
						value={
							invoice.dueDate === null ? null : (
								<TimeCell iso={invoice.dueDate} format="date" />
							)
						}
					/>
					<Field
						label="Days until due"
						value={
							invoice.daysUntilDue === null
								? null
								: COUNT.format(invoice.daysUntilDue)
						}
						hideWhenNull
					/>
					<Field
						label="Amount paid"
						value={
							invoice.amountPaid > 0
								? formatMoney(invoice.amountPaid, invoice.currency)
								: null
						}
						hideWhenNull
					/>
					<Field
						label="Amount remaining"
						value={
							invoice.amountPaid > 0 && invoice.amountDue > 0
								? formatMoney(invoice.amountDue, invoice.currency)
								: null
						}
						hideWhenNull
					/>
					{invoice.subscriptionId === null ? (
						<Field
							label="Period"
							value={periodLabel(
								invoice.periodStart,
								invoice.periodEnd,
								undefined,
							)}
						/>
					) : (
						<SubscriptionPeriodField
							subscriptionId={invoice.subscriptionId}
							start={invoice.periodStart}
							end={invoice.periodEnd}
						/>
					)}
					<Field
						label="Billing reason"
						value={
							invoice.billingReason === "THRESHOLD" ? "Usage threshold" : null
						}
						hideWhenNull
					/>
					<Field
						label="Subscription"
						mono
						hideWhenNull
						value={
							invoice.subscriptionId === null ? null : (
								<Link
									className="domain-field__link"
									to="/subscriptions/$id"
									params={{ id: invoice.subscriptionId }}
									title={invoice.subscriptionId}
								>
									{shortId(invoice.subscriptionId)}
								</Link>
							)
						}
					/>
					<Field label="Description" span="full" value={invoice.description} />
					<Field
						label="Finalized"
						value={timeValue(invoice.finalizedAt)}
						hideWhenNull
					/>
					<Field label="Paid" value={timeValue(invoice.paidAt)} hideWhenNull />
					<Field
						label="Voided"
						value={timeValue(invoice.voidedAt)}
						hideWhenNull
					/>
					<Field
						label="Marked uncollectible"
						value={timeValue(invoice.markedUncollectibleAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</Card>
			{collection === null ? null : (
				<InvoiceCollectionCard collection={collection} />
			)}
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
			{invoice.status === "DRAFT" ? null : (
				<InvoiceCreditNotesCard
					invoice={invoice}
					lines={lines}
					readOnly={readOnly}
				/>
			)}
			<PaymentIntentsCard
				intents={paymentIntents}
				record="invoice"
				empty={settled ? "No payment intents for this invoice." : undefined}
			/>
			<TimelineCard
				events={timeline}
				record="invoice"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "invoice",
							objectId: physicalId(invoice.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>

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
