import { toast } from "@senly/ui/react/toast";
import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Star } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailMenuItem,
} from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
	KeyFacts,
	MetadataCard,
	RawDataCard,
} from "../../components/detail-layout";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import { EVENT_TABLE_COLUMNS } from "../../components/related-cards";
import { RelatedPagedTable } from "../../components/related-table";
import { physicalId, READ_ONLY_REASON } from "../../lib/detail-copy";
import { shortId } from "../../lib/domain-format";
import { sentenceCase } from "../../lib/domain-labels";
import {
	useMakeDefaultPaymentMethod,
	usePaymentMethod,
} from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { INVOICE_TABLE_COLUMNS } from "../customers/related-columns";
import { SUBSCRIPTION_LIST_TABLE_COLUMNS } from "../customers/related-table-columns";
import { encodeFilter, initialTableSearch } from "../database/search";
import type { TableSearch } from "../database/search";
import { SUBSCRIPTION_STATUS_LABELS } from "../subscriptions/format";
import { initialPaymentMethodsSearch } from "./search";
import {
	DefaultBadge,
	PaymentMethodStateBadge,
	paymentMethodProviderLabel,
} from "./state";
import {
	PaymentMethodAttachSheet,
	PaymentMethodDeleteDialog,
	PaymentMethodDetachDialog,
	PaymentMethodMetadataSheet,
} from "./write";

import "../domain.css";
import "./payment-methods.css";

const route = getRouteApi("/payment-methods/$id");

const SECTION = "Payment methods";

const TABLE = "payment_methods";

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };

const SUBSCRIPTION_FILTER_LABELS = {
	status: SUBSCRIPTION_STATUS_LABELS,
};

const DETACH_FIRST = "Payment method is attached";

const CHARGED_BY_ACTIVE = "An active subscription charges this payment method.";

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 6 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Subscriptions", rows: 2 },
		{ kind: "table", title: "Invoices", rows: 2 },
		{ kind: "table", title: "Events", rows: 3 },
		{ kind: "json", title: "Raw data" },
	],
};

const databaseSearch = (id: string): TableSearch => ({
	...initialTableSearch("public"),
	filter: [
		encodeFilter({ column: "id", operator: "eq", value: physicalId(id) }),
	],
});

export const PaymentMethodDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const detail = usePaymentMethod(client, id, !deleted);
	const makeDefault = useMakeDefaultPaymentMethod(client);
	const [editing, setEditing] = useState(false);
	const [attaching, setAttaching] = useState(false);
	const [detaching, setDetaching] = useState(false);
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

	const runMakeDefault = useCallback((): void => {
		setDefault(id, {
			onSuccess: () =>
				toast.success({
					title: "Default payment method changed",
					description: phoneNumber,
				}),
		});
	}, [setDefault, id, phoneNumber]);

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
				label: "Detach payment method…",
				group: "This page",
				keywords: ["remove", "unlink", "customer"],
				run: () => setDetaching(true),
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
				notFound="unknown_payment_method"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { paymentMethod } = detail.data;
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
			icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
			disabledReason: readOnly,
			onSelect: () => setEditing(true),
		});
	}
	if (paymentMethod.state === "attached") {
		secondary.push({
			id: "make-default",
			label: "Make default",
			name: `Make ${paymentMethod.phoneNumber} the default payment method`,
			icon: <Star aria-hidden="true" data-icon="inline-start" />,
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
			onSelect: () => setDetaching(true),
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
		<DetailPage
			title={paymentMethod.phoneNumber}
			section={SECTION}
			header={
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
					idSubject="payment method ID"
					actions={
						<DetailActions
							menuLabel="More payment method actions"
							secondary={secondary}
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
								label: "Type",
								value: sentenceCase(paymentMethod.payerType),
							},
							{
								label: "Network",
								mono: true,
								hideWhenNull: true,
								value: paymentMethod.network,
							},
							{
								label: "Provider",
								value: paymentMethodProviderLabel(paymentMethod.provider),
							},
							{
								label: "Customer",
								mono:
									paymentMethod.customerId !== null &&
									paymentMethod.customerName === null,
								value: customerLink,
							},
							{ label: "Default", value: isDefault ? "Yes" : "No" },
							{
								label: "Last used",
								value:
									paymentMethod.lastUsedAt === null
										? "Never"
										: timeValue(paymentMethod.lastUsedAt),
							},
							{ label: "Created", value: timeValue(paymentMethod.createdAt) },
							{
								label: "Updated",
								value: timeValue(paymentMethod.updatedAt),
								hideWhenNull: true,
							},
							{
								label: "Deleted",
								value: timeValue(paymentMethod.deletedAt),
								hideWhenNull: true,
							},
						]}
					/>

					<MetadataCard metadata={paymentMethod.metadata} />
				</>
			}
			main={
				<>
					<RelatedPagedTable
						relation="payment-methods.subscriptions"
						parentId={paymentMethod.id}
						title="Subscriptions"
						noun="subscriptions"
						columns={SUBSCRIPTION_LIST_TABLE_COLUMNS}
						filterLabels={SUBSCRIPTION_FILTER_LABELS}
					/>

					<RelatedPagedTable
						relation="payment-methods.invoices"
						parentId={paymentMethod.id}
						title="Invoices"
						noun="invoices"
						columns={INVOICE_TABLE_COLUMNS}
					/>

					<RelatedPagedTable
						relation="payment-methods.events"
						parentId={paymentMethod.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard
						table={TABLE}
						id={paymentMethod.id}
						record={paymentMethod}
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

					<PaymentMethodDetachDialog
						paymentMethod={paymentMethod}
						landing={heading}
						open={detaching}
						onOpenChange={setDetaching}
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
				</>
			}
		/>
	);
};
