import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { toast } from "@senly/ui/toast";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	InvoiceFull,
	InvoiceLine,
	InvoiceStatus,
} from "../../../../src/lanes/domain/contract";
import {
	PaymentIntentsCard,
	TimelineCard,
} from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { isStaleInvoiceWrite } from "../../lib/domain-errors";
import {
	formatDate,
	formatDateTime,
	formatListDate,
	formatMoney,
	isPastDue,
	listTimeTitle,
	orDash,
	shortId,
} from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useFinalizeInvoice, useInvoice } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { invoiceActionsFor } from "./actions";
import type { InvoiceAction } from "./actions";
import { dueOrPaid, showsAmountDue } from "./format";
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

/**
 * The status the SDK stores, never a claim that money moved: Paid is set
 * only after the provider confirms. Uncollectible is the one failure; Void
 * is a decision, so it stays quiet. An open invoice past its due date reads
 * "Past due" in the warning tone: the word changes too, so colour is not the
 * only signal.
 */
export const INVOICE_STATUSES: Record<
	InvoiceStatus,
	{ label: string; tone: StatusTone }
> = {
	DRAFT: { label: "Draft", tone: "neutral" },
	OPEN: { label: "Open", tone: "neutral" },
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

/** A labelled value in a card. */
const Field = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span className="domain-field__value">{children}</span>
	</div>
);

/** A lifecycle timestamp, shown only once the invoice reached it. */
const StampField = ({
	label,
	at,
}: {
	label: string;
	at: string | null;
}): ReactElement | null =>
	at === null ? null : (
		<Field label={label}>
			<span title={at}>{formatDateTime(at)}</span>
		</Field>
	);

/**
 * The header's one forward-looking fact: when an unpaid invoice falls due,
 * or, with no due date, what is still owed. A paid or void invoice owes
 * nothing, so it says nothing.
 */
const InvoiceDueStamp = ({
	invoice,
}: {
	invoice: InvoiceFull;
}): ReactElement | null => {
	const when = dueOrPaid(invoice);
	if (when?.prefix === "Due") {
		return (
			<time
				className="domain-detail__stamp"
				dateTime={when.at}
				title={listTimeTitle(when.at)}
			>{`Due ${formatListDate(when.at)}`}</time>
		);
	}
	if (showsAmountDue(invoice.status) && invoice.amountDue > 0) {
		return (
			<span className="domain-detail__stamp">
				{`${formatMoney(invoice.amountDue, invoice.currency)} due`}
			</span>
		);
	}
	return null;
};

const periodLabel = (start: string | null, end: string | null): string =>
	start === null && end === null
		? "—"
		: `${formatDate(start)}–${formatDate(end)}`;

const InvoiceFields = ({ invoice }: { invoice: InvoiceFull }): ReactElement => (
	<div className="domain-fields">
		<Field label="Customer">
			<Link
				className="domain-field__link"
				to="/customers/$id"
				params={{ id: invoice.customerId }}
				title={invoice.customerId}
			>
				{invoice.customerName ?? invoice.customerId}
			</Link>
		</Field>
		<Field label="Collection method">
			{COLLECTION_METHOD_LABELS[invoice.collectionMethod]}
		</Field>
		<Field label="Due date">
			{invoice.dueDate === null ? (
				"—"
			) : (
				<span title={invoice.dueDate}>{formatDate(invoice.dueDate)}</span>
			)}
		</Field>
		{invoice.daysUntilDue === null ? null : (
			<Field label="Days until due">{COUNT.format(invoice.daysUntilDue)}</Field>
		)}
		<Field label="Period">
			{periodLabel(invoice.periodStart, invoice.periodEnd)}
		</Field>
		<Field label="Subscription">
			{invoice.subscriptionId === null ? (
				"—"
			) : (
				<Link
					className="domain-field__link"
					to="/subscriptions/$id"
					params={{ id: invoice.subscriptionId }}
					title={invoice.subscriptionId}
					translate="no"
				>
					{invoice.subscriptionId}
				</Link>
			)}
		</Field>
		<Field label="Description">{orDash(invoice.description)}</Field>
		<StampField label="Created" at={invoice.createdAt} />
		<StampField label="Finalized" at={invoice.finalizedAt} />
		<StampField label="Paid" at={invoice.paidAt} />
		<StampField label="Voided" at={invoice.voidedAt} />
		<StampField
			label="Marked uncollectible"
			at={invoice.markedUncollectibleAt}
		/>
	</div>
);

/** A priced line's price, linked; a custom line has none. */
const LinePrice = ({ priceId }: { priceId: string | null }): ReactElement =>
	priceId === null ? (
		<TableCell className="domain-cell--muted">—</TableCell>
	) : (
		<TableCell>
			<Link
				to="/prices/$id"
				params={{ id: priceId }}
				className="domain-row-link"
				title={`Open ${priceId}`}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(priceId)}
				</span>
			</Link>
		</TableCell>
	);

/**
 * The invoice's totals as the SDK stored them, under the Amount column.
 * `actions` adds the trailing cell a draft's row-actions column needs.
 */
const TotalsFooter = ({
	invoice,
	actions,
}: {
	invoice: InvoiceFull;
	actions: boolean;
}): ReactElement => {
	const rows = [
		{ label: "Subtotal", minor: invoice.subtotal },
		{ label: "VAT", minor: invoice.tax },
		// `-0` would print as "-KES 0.00".
		{
			label: "Discount",
			minor: invoice.discount === 0 ? 0 : -invoice.discount,
		},
		{ label: "Total", minor: invoice.total },
		{ label: "Amount paid", minor: invoice.amountPaid },
		{ label: "Amount due", minor: invoice.amountDue },
	];
	return (
		<TableFooter>
			{rows.map((row) => (
				<TableRow key={row.label}>
					<TableCell colSpan={5} className="domain-cell--amount">
						{row.label}
					</TableCell>
					<TableCell className="domain-cell--amount">
						{formatMoney(row.minor, invoice.currency)}
					</TableCell>
					{actions ? <TableCell /> : null}
				</TableRow>
			))}
		</TableFooter>
	);
};

const LinesCard = ({
	invoice,
	lines,
	editable,
	readOnly,
	onAdd,
	onEdit,
	onRemove,
}: {
	invoice: InvoiceFull;
	lines: InvoiceLine[];
	/** A draft: the card carries Add line, each row Edit and Remove. */
	editable: boolean;
	readOnly: boolean;
	onAdd: () => void;
	onEdit: (line: InvoiceLine) => void;
	onRemove: (line: InvoiceLine) => void;
}): ReactElement => {
	const money = (minor: number): string => formatMoney(minor, invoice.currency);
	const rowLabel = (action: string, line: InvoiceLine): string =>
		readOnly
			? `${action} "${line.description}" — unavailable, this connector is read-only`
			: `${action} "${line.description}"`;
	const title = (
		<h2 className="domain-card__title">
			Lines
			<Badge variant="secondary">{lines.length}</Badge>
		</h2>
	);
	return (
		<Card className="domain-card">
			{/* The head row pushes its last child to the trailing edge, so a
			    card without Add line keeps its title bare. */}
			{editable ? (
				<div className="domain-card__head">
					{title}
					<Button
						variant="outline"
						size="sm"
						disabled={readOnly}
						focusableWhenDisabled
						aria-label={
							readOnly
								? "Add line — unavailable, this connector is read-only"
								: "Add line"
						}
						onClick={onAdd}
					>
						<Plus size={13} aria-hidden="true" data-icon="inline-start" />
						Add line
					</Button>
				</div>
			) : (
				title
			)}
			{lines.length === 0 ? (
				<p className="domain-panel__empty">
					{invoice.status === "DRAFT"
						? "No lines yet. A draft needs at least one line before it can be finalized."
						: "This invoice has no lines."}
				</p>
			) : (
				<Table className="domain-related-table" density="compact">
					<TableHeader>
						<TableRow>
							<TableHead>Description</TableHead>
							<TableHead>Price</TableHead>
							<TableHead className="domain-cell--amount">Quantity</TableHead>
							<TableHead className="domain-cell--amount">Unit amount</TableHead>
							<TableHead className="domain-cell--amount">VAT</TableHead>
							<TableHead className="domain-cell--amount">Amount</TableHead>
							{editable ? (
								// Named, not captioned: an absolutely placed hidden label
								// escapes the table's scroll box and widens the page.
								<TableHead
									className="domain-cell--actions"
									aria-label="Actions"
								/>
							) : null}
						</TableRow>
					</TableHeader>
					<TableBody>
						{lines.map((line) => (
							<TableRow key={line.id}>
								<TableCell title={line.description}>
									<span className="domain-cell__clip">{line.description}</span>
								</TableCell>
								<LinePrice priceId={line.priceId} />
								<TableCell className="domain-cell--amount">
									{COUNT.format(line.quantity)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.unitAmount)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.taxAmount)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.amount)}
								</TableCell>
								{editable ? (
									<TableCell className="domain-cell--actions">
										<span className="domain-cell__actions">
											<Button
												variant="ghost"
												size="icon-sm"
												disabled={readOnly}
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
												disabled={readOnly}
												focusableWhenDisabled
												aria-label={rowLabel("Remove", line)}
												title={rowLabel("Remove", line)}
												onClick={() => onRemove(line)}
											>
												<Trash2 aria-hidden="true" />
											</Button>
										</span>
									</TableCell>
								) : null}
							</TableRow>
						))}
					</TableBody>
					<TotalsFooter invoice={invoice} actions={editable} />
				</Table>
			)}
		</Card>
	);
};

type LineTarget = { open: boolean; line: InvoiceLine | null };

export const InvoiceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useInvoice(client, id);
	const finalize = useFinalizeInvoice(client, id);
	const backToList = useBackToList();
	const [editing, setEditing] = useState(false);
	// Each keeps its line while closing, so the exit never shows another title.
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
	// A status change unmounts the button that made it; focus lands here
	// rather than falling to the document.
	const heading = useRef<HTMLHeadingElement>(null);
	const finalizeInvoice = finalize.mutate;
	const runFinalize = useCallback((): void => {
		finalizeInvoice(undefined, {
			onSuccess: (saved) => {
				toast({ title: "Invoice finalized", description: saved.number });
				heading.current?.focus();
			},
			onError: (error) => {
				if (isStaleInvoiceWrite(error)) heading.current?.focus();
			},
		});
	}, [finalizeInvoice]);

	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const status = loaded?.invoice.status;
	const lineCount = loaded?.lines.length ?? 0;
	const finalizing = finalize.isPending;
	const actions = useMemo<StudioAction[]>(() => {
		if (status === undefined) return [];
		const pageActions: StudioAction[] = [];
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
					// No dialog behind the button either, so no "…" in the label.
					if (offer.disabledReason === null && !finalizing) {
						pageActions.push({
							id: "invoice.finalize",
							label: "Finalize invoice",
							group: "This page",
							keywords: ["issue", "open", "send"],
							run: runFinalize,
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
	}, [status, lineCount, finalizing, runFinalize]);
	useRegisterActions(actions);

	const back = (
		<Link
			to="/invoices"
			search={initialInvoicesSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Invoices
		</Link>
	);

	if (detail.error !== null) {
		return (
			<div className="domain-detail">
				{back}
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			</div>
		);
	}

	if (detail.data === undefined) {
		return (
			<div className="domain-detail" aria-busy="true">
				{back}
				<div className="domain-detail__heading">
					<Skeleton className="domain-line domain-line--title" />
					<Skeleton className="domain-line domain-line--id" />
				</div>
				<Skeleton className="domain-detail__skeleton" />
			</div>
		);
	}

	const { invoice, lines, paymentIntents, timeline } = detail.data;
	const offers = invoiceActionsFor(invoice.status, lines.length);
	const offer = (action: InvoiceAction) =>
		offers.find((entry) => entry.action === action);
	const edit = offer("edit");
	const addLine = offer("add_line");
	const finalizeOffer = offer("finalize");
	const voidOffer = offer("void");
	const uncollectible = offer("mark_uncollectible");
	const writeLabel = (action: string, reason: string | null = null): string => {
		if (handshake.readOnly) {
			return `${action} — unavailable, this connector is read-only`;
		}
		return reason === null ? action : `${action} — ${reason}`;
	};

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<div className="domain-detail__title">
						<h1 ref={heading} className="domain-detail__amount" tabIndex={-1}>
							{formatMoney(invoice.total, invoice.currency)}
						</h1>
					</div>
					<div className="domain-detail__actions">
						{edit === undefined ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={writeLabel("Edit")}
								onClick={() => setEditing(true)}
							>
								<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
								Edit
							</Button>
						)}
						{voidOffer === undefined ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={writeLabel("Void")}
								onClick={() => setFinalAction({ open: true, action: "void" })}
							>
								Void
							</Button>
						)}
						{uncollectible === undefined ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={writeLabel("Mark uncollectible")}
								onClick={() =>
									setFinalAction({ open: true, action: "mark_uncollectible" })
								}
							>
								Mark uncollectible
							</Button>
						)}
						{finalizeOffer === undefined ? null : (
							<Button
								size="sm"
								disabled={
									handshake.readOnly ||
									finalizeOffer.disabledReason !== null ||
									finalize.isPending
								}
								focusableWhenDisabled
								aria-busy={finalize.isPending}
								aria-label={writeLabel(
									"Finalize",
									finalizeOffer.disabledReason,
								)}
								title={
									finalizeOffer.disabledReason === null
										? undefined
										: writeLabel("Finalize", finalizeOffer.disabledReason)
								}
								onClick={runFinalize}
							>
								{finalize.isPending ? (
									<LoaderCircle
										className="domain-spin"
										aria-hidden="true"
										data-icon="inline-start"
									/>
								) : null}
								Finalize
							</Button>
						)}
					</div>
				</div>
				<div className="domain-detail__meta">
					<span translate="no">{invoice.number}</span>
					<InvoiceStatusBadge
						status={invoice.status}
						dueDate={invoice.dueDate}
					/>
					<InvoiceDueStamp invoice={invoice} />
					<IdChip id={invoice.id} label="Copy invoice id" />
				</div>
			</div>

			<Card className="domain-card">
				<h2 className="domain-card__title">Invoice</h2>
				<InvoiceFields invoice={invoice} />
			</Card>

			<LinesCard
				invoice={invoice}
				lines={lines}
				editable={addLine !== undefined}
				readOnly={handshake.readOnly}
				onAdd={() => setLineSheet({ open: true, line: null })}
				onEdit={(line) => setLineSheet({ open: true, line })}
				onRemove={(line) => setRemoving({ open: true, line })}
			/>
			<PaymentIntentsCard intents={paymentIntents} record="invoice" />
			<TimelineCard events={timeline} record="invoice" />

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
		</div>
	);
};
