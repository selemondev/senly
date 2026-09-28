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
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	EventSummary,
	InvoiceFull,
	InvoiceLine,
	InvoiceStatus,
	PaymentIntentSummary,
} from "../../../../src/lanes/domain/contract";
import { isStaleInvoiceWrite } from "../../lib/domain-errors";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useFinalizeInvoice, useInvoice } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { invoiceActionsFor } from "./actions";
import type { InvoiceAction } from "./actions";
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

const COUNT = new Intl.NumberFormat();

/**
 * The status the SDK stores, never a claim that money moved: Paid is set
 * only after the provider confirms. Uncollectible is the one failure; Void
 * is a decision, so it stays quiet. The badge always carries the word.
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

export const InvoiceStatusBadge = ({
	status,
}: {
	status: InvoiceStatus;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={INVOICE_STATUSES[status].tone}
	>
		{INVOICE_STATUSES[status].label}
	</Badge>
);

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
		<StampField label="Finalized" at={invoice.finalizedAt} />
		<StampField label="Paid" at={invoice.paidAt} />
		<StampField label="Voided" at={invoice.voidedAt} />
		<StampField
			label="Marked uncollectible"
			at={invoice.markedUncollectibleAt}
		/>
	</div>
);

/** The description leads; a priced line's price links beneath it. */
const LineDescription = ({ line }: { line: InvoiceLine }): ReactElement => (
	<div className="domain-cell__stack">
		<span className="domain-cell__lead" title={line.description}>
			{line.description}
		</span>
		{line.priceId === null ? null : (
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
		)}
	</div>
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
					<TableCell colSpan={4} className="domain-cell--amount">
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
				<Table className="domain-related-table">
					<TableHeader>
						<TableRow>
							<TableHead>Description</TableHead>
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
								<TableCell>
									<LineDescription line={line} />
								</TableCell>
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

const PaymentIntentsCard = ({
	intents,
}: {
	intents: PaymentIntentSummary[];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Payment intents
			<Badge variant="secondary">{intents.length}</Badge>
		</h2>
		{intents.length === 0 ? (
			<p className="domain-panel__empty">
				No payment intents for this invoice yet.
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Payment intent</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className="domain-cell--amount">Amount</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{intents.map((intent) => (
						<TableRow key={intent.id}>
							<TableCell>
								<Link
									to="/payment-intents/$id"
									params={{ id: intent.id }}
									className="domain-row-link"
									title={`Open ${intent.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{shortId(intent.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(intent.status)}
								>
									{intent.status}
								</Badge>
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(intent.amount, intent.currency)}
							</TableCell>
							<TableCell title={intent.createdAt}>
								{formatDate(intent.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

const TimelineCard = ({ events }: { events: EventSummary[] }): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Timeline
			<Badge variant="secondary">{events.length}</Badge>
		</h2>
		{events.length === 0 ? (
			<p className="domain-panel__empty">
				No events reference this invoice yet.
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Event</TableHead>
						<TableHead>Type</TableHead>
						<TableHead className="domain-cell--amount">Attempts</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{events.map((event) => (
						<TableRow key={event.id}>
							<TableCell>
								<Link
									to="/events/$id"
									params={{ id: event.id }}
									className="domain-row-link"
									title={`Open ${event.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{shortId(event.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell className="domain-cell--muted">{event.type}</TableCell>
							<TableCell
								className="domain-cell--amount"
								title={`Attempts: ${event.successfulDeliveries} succeeded, ${event.failedDeliveries} failed`}
							>
								{event.successfulDeliveries} / {event.failedDeliveries}
							</TableCell>
							<TableCell title={event.createdAt}>
								{formatDateTime(event.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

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

	const runFinalize = (): void => {
		finalize.mutate(undefined, {
			onSuccess: (saved) => {
				toast({ title: "Invoice finalized", description: saved.number });
				heading.current?.focus();
			},
			onError: (error) => {
				if (isStaleInvoiceWrite(error)) heading.current?.focus();
			},
		});
	};

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1
						ref={heading}
						className="domain-detail__title"
						translate="no"
						tabIndex={-1}
					>
						{invoice.number}
					</h1>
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
					<InvoiceStatusBadge status={invoice.status} />
					<IdChip id={invoice.id} label="Copy invoice id" />
					<span
						className="domain-detail__stamp"
						title={invoice.createdAt}
					>{`Created ${formatDate(invoice.createdAt)}`}</span>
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
			<PaymentIntentsCard intents={paymentIntents} />
			<TimelineCard events={timeline} />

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
