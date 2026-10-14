import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	DETAIL_RELATED_LIMIT,
	invoiceStatusSchema,
	subscriptionStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { PaymentMethodDetail } from "../../../../src/lanes/domain/contract";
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
import { JsonCard } from "../../components/json-card";
import { RelatedCard, TimelineCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney, shortId } from "../../lib/domain-format";
import {
	useDetachPaymentMethod,
	useMakeDefaultPaymentMethod,
	usePaymentMethod,
} from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { encodeFilter, initialTableSearch } from "../database/search";
import type { TableSearch } from "../database/search";
import { initialEventsSearch } from "../events/search";
import { InvoiceStatusBadge } from "../invoices/detail";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { initialPaymentMethodsSearch } from "./search";
import {
	DefaultBadge,
	PaymentMethodStateBadge,
	paymentMethodProviderLabel,
} from "./state";
import {
	PaymentMethodAttachSheet,
	PaymentMethodDeleteDialog,
	PaymentMethodMetadataSheet,
} from "./write";

import "../domain.css";
import "./payment-methods.css";

const route = getRouteApi("/payment-methods/$id");

const SECTION = "Payment methods";

const TABLE = "payment_methods";

const EDIT_HOTKEY: RawHotkey = { key: "E" };

/** The SDK deletes only a detached method, so an attached one says what unlocks it. */
const DETACH_FIRST = "delete is available once the method is detached";

/** The SDK refuses to detach a method an active subscription charges. */
const CHARGED_BY_ACTIVE = "An active subscription charges this payment method.";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Subscriptions", rows: 2 },
	{ kind: "table", title: "Open invoices", rows: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
];

/** The explorer filtered to this one row, which stores the bare uuid. */
const databaseSearch = (id: string): TableSearch => ({
	...initialTableSearch("public"),
	filter: [
		encodeFilter({ column: "id", operator: "eq", value: physicalId(id) }),
	],
});

const muted = <span className="domain-cell--muted">—</span>;

type ChargedSubscription = PaymentMethodDetail["subscriptions"][number];
type ChargedInvoice = PaymentMethodDetail["invoices"][number];

const SUBSCRIPTION_COLUMNS: ReadonlyArray<DomainColumn<ChargedSubscription>> = [
	{
		id: "id",
		header: "Subscription",
		kind: "id",
		priority: 1,
		cell: (row) => (
			<Link
				to="/subscriptions/$id"
				params={{ id: row.id }}
				className="domain-row-link"
				title={row.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(row.id)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		// The row types the status as a string, so an unknown one shows as itself.
		cell: (row) => {
			const status = subscriptionStatusSchema.safeParse(row.status);
			return status.success ? (
				<SubscriptionStatusBadge status={status.data} />
			) : (
				<StatusBadge tone="neutral">{row.status}</StatusBadge>
			);
		},
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 2,
		cell: (row) => row.productName ?? muted,
	},
	{
		id: "periodEnd",
		header: "Period end",
		kind: "date",
		priority: 2,
		cell: (row) => <TimeCell iso={row.currentPeriodEnd} format="date" />,
	},
];

const INVOICE_COLUMNS: ReadonlyArray<DomainColumn<ChargedInvoice>> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
		cell: (row) => (
			<Link
				to="/invoices/$id"
				params={{ id: row.id }}
				className="domain-row-link"
				title={row.id}
			>
				<span className="domain-row-link__id" translate="no">
					{row.number ?? shortId(row.id)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => {
			const status = invoiceStatusSchema.safeParse(row.status);
			return status.success ? (
				<InvoiceStatusBadge status={status.data} dueDate={row.dueDate} />
			) : (
				<StatusBadge tone="neutral">{row.status}</StatusBadge>
			);
		},
	},
	{
		id: "amountDue",
		header: "Amount due",
		kind: "money",
		priority: 1,
		cell: (row) => formatMoney(row.amountDue, row.currency),
	},
	{
		id: "due",
		header: "Due",
		kind: "date",
		priority: 2,
		cell: (row) => <TimeCell iso={row.dueDate} format="date" prefix="Due" />,
	},
];

export const PaymentMethodDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	// Disabling the read before the invalidation lands avoids a "No such payment method" flash on the way to the list.
	const [deleted, setDeleted] = useState(false);
	const detail = usePaymentMethod(client, id, !deleted);
	const makeDefault = useMakeDefaultPaymentMethod(client);
	const detach = useDetachPaymentMethod(client, id);
	const [editing, setEditing] = useState(false);
	const [attaching, setAttaching] = useState(false);
	const [removing, setRemoving] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);

	const method = detail.error === null ? detail.data?.paymentMethod : undefined;
	const state = method?.state;
	const phoneNumber = method?.phoneNumber ?? "";
	const writable = method !== undefined && !handshake.readOnly;
	const attached = state === "default" || state === "attached";
	const chargedByActive =
		detail.error === null &&
		(detail.data?.subscriptions.some((s) => s.status === "ACTIVE") ?? false);

	const { mutate: setDefault } = makeDefault;
	const { mutate: detachMethod } = detach;

	const runMakeDefault = useCallback((): void => {
		setDefault(id, {
			onSuccess: () =>
				toast({
					title: "Default payment method changed",
					description: phoneNumber,
				}),
		});
	}, [setDefault, id, phoneNumber]);

	const runDetach = useCallback((): void => {
		detachMethod(undefined, {
			onSuccess: () =>
				toast({ title: "Payment method detached", description: phoneNumber }),
		});
	}, [detachMethod, phoneNumber]);

	// Only what the record's state allows reaches the palette, and no write does while Studio is read-only.
	const actions = useMemo<StudioAction[]>(() => {
		if (state === undefined) return [];
		const found: StudioAction[] = [];
		if (writable && state !== "deleted") {
			found.push({
				id: "payment-method.edit-metadata",
				label: "Edit payment method metadata",
				group: "This page",
				hotkey: EDIT_HOTKEY,
				keywords: ["update", "change", "metadata"],
				run: () => setEditing(true),
			});
		}
		if (writable && state === "attached") {
			found.push({
				id: "payment-method.make-default",
				label: "Make payment method default",
				group: "This page",
				keywords: ["default", "primary", "customer"],
				run: runMakeDefault,
			});
		}
		if (writable && attached && !chargedByActive) {
			found.push({
				id: "payment-method.detach",
				label: "Detach payment method",
				group: "This page",
				keywords: ["remove", "unlink", "customer"],
				run: runDetach,
			});
		}
		if (writable && state === "detached") {
			found.push(
				{
					id: "payment-method.attach",
					label: "Attach payment method to customer…",
					group: "This page",
					keywords: ["link", "customer", "assign"],
					run: () => setAttaching(true),
				},
				{
					id: "payment-method.delete",
					label: "Delete payment method…",
					group: "This page",
					keywords: ["remove"],
					run: () => setRemoving(true),
				},
			);
		}
		found.push({
			id: "payment-method.database",
			label: "Open in database",
			group: "This page",
			keywords: ["table", "row", TABLE],
			run: () => {
				void navigate({
					to: "/database/$table",
					params: { table: TABLE },
					search: databaseSearch(id),
				});
			},
		});
		return found;
	}, [
		state,
		writable,
		attached,
		chargedByActive,
		runMakeDefault,
		runDetach,
		navigate,
		id,
	]);
	useRegisterActions(actions);

	const back = (
		<DetailBackLink to="/payment-methods" search={initialPaymentMethodsSearch}>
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

	const { paymentMethod, subscriptions, invoices, events } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const isDefault = paymentMethod.state === "default";
	const customerLink =
		paymentMethod.customerId === null ? null : (
			<Link
				className="domain-field__link"
				to="/customers/$id"
				params={{ id: paymentMethod.customerId }}
				title={
					paymentMethod.customerName === null
						? paymentMethod.customerId
						: `${paymentMethod.customerName} · ${paymentMethod.customerId}`
				}
			>
				{paymentMethod.customerName ?? (
					<span translate="no">{shortId(paymentMethod.customerId)}</span>
				)}
			</Link>
		);

	const secondary: DetailAction[] = [];
	if (paymentMethod.state !== "deleted") {
		secondary.push({
			id: "edit-metadata",
			label: "Edit metadata",
			name: "Edit payment method metadata",
			icon: <Pencil size={13} aria-hidden="true" data-icon="inline-start" />,
			disabledReason: readOnly,
			onSelect: () => setEditing(true),
		});
	}
	if (paymentMethod.state === "attached") {
		secondary.push({
			id: "make-default",
			label: "Make default",
			name: `Make ${paymentMethod.phoneNumber} the default payment method`,
			disabledReason: readOnly,
			pending: makeDefault.isPending,
			onSelect: runMakeDefault,
		});
	}
	if (attached) {
		secondary.push({
			id: "detach",
			label: "Detach",
			name: `Detach ${paymentMethod.phoneNumber}`,
			disabledReason: readOnly ?? (chargedByActive ? CHARGED_BY_ACTIVE : null),
			pending: detach.isPending,
			onSelect: runDetach,
		});
	}
	if (paymentMethod.state === "detached") {
		secondary.push({
			id: "attach",
			label: "Attach to customer",
			name: `Attach ${paymentMethod.phoneNumber} to a customer`,
			disabledReason: readOnly,
			onSelect: () => setAttaching(true),
		});
	}

	const menu: DetailMenuItem[] = [
		{
			id: "database",
			label: "Open in database",
			render: (
				<Link
					to="/database/$table"
					params={{ table: TABLE }}
					search={databaseSearch(paymentMethod.id)}
				/>
			),
		},
	];
	if (paymentMethod.state !== "deleted") {
		menu.push({
			id: "delete",
			label: "Delete payment method…",
			destructive: true,
			disabledReason: readOnly ?? (attached ? DETACH_FIRST : null),
			onSelect: () => setRemoving(true),
		});
	}

	return (
		<DetailPage title={paymentMethod.phoneNumber} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={
					<span className="payment-method__phone" translate="no">
						{paymentMethod.phoneNumber}
					</span>
				}
				status={
					<>
						<PaymentMethodStateBadge state={paymentMethod.state} />
						{isDefault ? <DefaultBadge /> : null}
					</>
				}
				meta={[
					customerLink === null ? null : (
						<DetailStamp key="customer">{customerLink}</DetailStamp>
					),
					<CreatedStamp key="created" iso={paymentMethod.createdAt} />,
				]}
				id={paymentMethod.id}
				idLabel="Copy payment method id"
				actions={
					<DetailActions
						menuLabel="More payment method actions"
						secondary={secondary}
						menu={menu}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Provider"
						value={paymentMethodProviderLabel(paymentMethod.provider)}
					/>
					<Field
						label="Customer"
						mono={
							paymentMethod.customerId !== null &&
							paymentMethod.customerName === null
						}
						value={customerLink}
					/>
					<Field label="Default" value={isDefault ? "Yes" : "No"} />
					<Field
						label="Last used"
						value={
							paymentMethod.lastUsedAt === null
								? "Never"
								: timeValue(paymentMethod.lastUsedAt)
						}
					/>
					<Field label="Created" value={timeValue(paymentMethod.createdAt)} />
					<Field
						label="Updated"
						value={timeValue(paymentMethod.updatedAt)}
						hideWhenNull
					/>
					<Field
						label="Deleted"
						value={timeValue(paymentMethod.deletedAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</Card>

			<RelatedCard
				title="Subscriptions"
				columns={SUBSCRIPTION_COLUMNS}
				rows={subscriptions}
				limit={DETAIL_RELATED_LIMIT}
				empty="No live subscription charges this payment method."
			/>

			<RelatedCard
				title="Open invoices"
				columns={INVOICE_COLUMNS}
				rows={invoices}
				limit={DETAIL_RELATED_LIMIT}
				empty="No open or draft invoice charges this payment method."
			/>

			<TimelineCard
				events={events}
				record="payment method"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "payment_method",
							objectId: physicalId(paymentMethod.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>

			<JsonCard
				title="Metadata"
				sections={[{ label: "Metadata", value: paymentMethod.metadata }]}
			/>

			<PaymentMethodMetadataSheet
				paymentMethod={paymentMethod}
				open={editing}
				onOpenChange={setEditing}
			/>
			<PaymentMethodAttachSheet
				paymentMethod={paymentMethod}
				open={attaching}
				onOpenChange={setAttaching}
			/>
			<PaymentMethodDeleteDialog
				paymentMethod={paymentMethod}
				open={removing}
				onOpenChange={setRemoving}
				onDeleted={() => {
					setDeleted(true);
					void navigate({
						to: "/payment-methods",
						search: initialPaymentMethodsSearch,
					});
				}}
			/>
		</DetailPage>
	);
};
