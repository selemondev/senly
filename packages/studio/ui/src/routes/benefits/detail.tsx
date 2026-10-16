import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Power, PowerOff, Unlink } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import {
	benefitGrantStatusSchema,
	DETAIL_RELATED_LIMIT,
} from "../../../../src/lanes/domain/contract";
import type { BenefitDetail } from "../../../../src/lanes/domain/contract";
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
import {
	disabledActionLabel,
	physicalId,
	READ_ONLY_REASON,
} from "../../lib/detail-copy";
import { explainDomainError } from "../../lib/domain-errors";
import { shortId } from "../../lib/domain-format";
import {
	useAttachBenefitProduct,
	useBenefit,
	useDetachBenefitProduct,
	useSetBenefitActive,
} from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import { useDomainClient } from "../customers/client";
import { encodeFilter, initialTableSearch } from "../database/search";
import type { TableSearch } from "../database/search";
import { initialEventsSearch } from "../events/search";
import { BenefitPropertiesList } from "./properties";
import { initialBenefitsSearch } from "./search";
import {
	BENEFIT_GRANT_STATUS_LABELS,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
	BenefitStateBadge,
	BenefitTypeBadge,
	benefitTypeLabel,
} from "./state";
import {
	BenefitAttachProductSheet,
	BenefitDeleteDialog,
	BenefitEditSheet,
} from "./write";

import "../domain.css";
import "./benefits.css";

const route = getRouteApi("/benefits/$id");

const SECTION = "Benefits";

const TABLE = "benefits";

const EDIT_HOTKEY: RawHotkey = { key: "E" };

const HELD_WHILE_ACTIVE =
	"Customers still hold this benefit. Deactivate it instead.";

const HELD_WHILE_INACTIVE =
	"Customers still hold this benefit. It can be deleted once their grants are revoked.";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Products", rows: 2 },
	{ kind: "table", title: "Grants", rows: 3 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
];

const databaseSearch = (id: string): TableSearch => ({
	...initialTableSearch("public"),
	filter: [
		encodeFilter({ column: "id", operator: "eq", value: physicalId(id) }),
	],
});

const muted = <span className="domain-cell--muted">—</span>;

const COUNT = new Intl.NumberFormat("en-US");

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

const formatSize = (bytes: number): string => {
	let size = bytes;
	let unit = 0;
	while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
		size /= 1024;
		unit += 1;
	}
	return new Intl.NumberFormat("en-US", {
		style: "unit",
		unit: BYTE_UNITS[unit],
		unitDisplay: "short",
		maximumFractionDigits: unit === 0 ? 0 : 1,
	}).format(size);
};

const fileTypeLabel = (file: BenefitFile): string | null => {
	const dot = file.filename.lastIndexOf(".");
	if (dot > 0 && dot < file.filename.length - 1) {
		return file.filename.slice(dot + 1).toUpperCase();
	}
	if (file.contentType === null) return null;
	const subtype = file.contentType.split(";")[0]?.split("/")[1]?.trim();
	return subtype === undefined || subtype === ""
		? file.contentType
		: subtype.toUpperCase();
};

type AttachedProduct = BenefitDetail["products"][number];
type RecentGrant = BenefitDetail["grants"][number];
type BenefitFile = BenefitDetail["files"][number];

const PRODUCT_COLUMNS: ReadonlyArray<DomainColumn<AttachedProduct>> = [
	{
		id: "name",
		header: "Product",
		kind: "text",
		priority: 1,
		cell: (product) => (
			<Link
				to="/products/$id"
				params={{ id: product.id }}
				className="domain-row-link"
				title={product.id}
			>
				{product.name}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (product) => (
			<StatusBadge tone={product.active ? "positive" : "neutral"}>
				{product.active ? "Active" : "Archived"}
			</StatusBadge>
		),
	},
];

const detachColumn = ({
	pendingId,
	readOnly,
	onDetach,
}: {
	pendingId: string | null;
	readOnly: string | null;
	onDetach: (product: AttachedProduct) => void;
}): DomainColumn<AttachedProduct> => ({
	id: "actions",
	header: "Actions",
	hideHeader: true,
	kind: "text",
	priority: 1,
	className: "domain-cell--actions",
	cell: (product) => {
		const pending = pendingId === product.id;
		const name = `Detach from ${product.name}`;
		const label =
			readOnly === null ? name : disabledActionLabel(name, readOnly);
		return (
			<span className="domain-cell__actions">
				<Button
					variant="ghost"
					size="sm"
					disabled={readOnly !== null || pendingId !== null}
					pending={pending}
					aria-label={label}
					title={readOnly === null ? undefined : label}
					onClick={() => onDetach(product)}
				>
					<Unlink aria-hidden="true" data-icon="inline-start" />
					Detach
				</Button>
			</span>
		);
	},
});

const GRANT_COLUMNS: ReadonlyArray<DomainColumn<RecentGrant>> = [
	{
		id: "id",
		header: "Grant",
		kind: "id",
		priority: 1,
		cell: (grant) => (
			<Link
				to="/benefit-grants/$id"
				params={{ id: grant.id }}
				className="domain-row-link"
				title={grant.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(grant.id)}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (grant) => <BenefitGrantStatusBadge status={grant.status} />,
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (grant) => (
			<Link
				to="/customers/$id"
				params={{ id: grant.customerId }}
				className="domain-field__link"
				title={
					grant.customerName === null
						? grant.customerId
						: `${grant.customerName} · ${grant.customerId}`
				}
			>
				{grant.customerName ?? (
					<span translate="no">{shortId(grant.customerId)}</span>
				)}
			</Link>
		),
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 2,
		cell: (grant) =>
			grant.fulfillmentStatus === null ? (
				muted
			) : (
				<BenefitDeliveryBadge status={grant.fulfillmentStatus} />
			),
	},
	{
		id: "granted",
		header: "Granted",
		kind: "datetime",
		priority: 2,
		cell: (grant) =>
			grant.grantedAt === null ? muted : <TimeCell iso={grant.grantedAt} />,
	},
];

const FILE_COLUMNS: ReadonlyArray<DomainColumn<BenefitFile>> = [
	{
		id: "filename",
		header: "File",
		kind: "text",
		priority: 1,
		title: (file) => file.filename,
		cell: (file) => <span translate="no">{file.filename}</span>,
	},
	{
		id: "size",
		header: "Size",
		kind: "count",
		priority: 1,
		cell: (file) => formatSize(file.size),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 2,
		title: (file) => file.contentType ?? undefined,
		cell: (file) => {
			const label = fileTypeLabel(file);
			return label === null ? muted : <span translate="no">{label}</span>;
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "date",
		priority: 2,
		cell: (file) => <TimeCell iso={file.createdAt} format="date" />,
	},
];

export const BenefitDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const detail = useBenefit(client, id, !deleted);
	const setActive = useSetBenefitActive(client, id);
	const detach = useDetachBenefitProduct(client);
	const attach = useAttachBenefitProduct(client, "caller");
	const [editing, setEditing] = useState(false);
	const [attaching, setAttaching] = useState(false);
	const [removing, setRemoving] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);

	const benefit = detail.error === null ? detail.data?.benefit : undefined;
	const state = benefit?.state;
	const name = benefit?.name ?? "";
	const live = state === "active" || state === "inactive";
	const writable = live && !handshake.readOnly;
	const held = (benefit?.grantedCount ?? 0) > 0;

	const { mutate: changeActive } = setActive;
	const { mutate: detachProduct } = detach;
	const { mutateAsync: attachProduct } = attach;

	const runSetActive = useCallback(
		(active: boolean): void => {
			changeActive(active, {
				onSuccess: () =>
					toast.success({
						title: active ? "Benefit activated" : "Benefit deactivated",
						description: name,
					}),
			});
		},
		[changeActive, name],
	);

	const runDetach = useCallback(
		(product: AttachedProduct): void => {
			const link = { benefitId: id, productId: product.id };
			const pair = `${name} · ${product.name}`;
			detachProduct(link, {
				onSuccess: () =>
					toast.success({
						title: "Benefit detached",
						description: pair,
						action: {
							label: "Undo",
							onClick: () =>
								void toast.promise(attachProduct(link), {
									loading: { title: "Reattaching benefit", description: pair },
									success: { title: "Benefit reattached", description: pair },
									error: (error) => ({
										title: "Couldn't reattach benefit",
										description:
											error instanceof Error
												? explainDomainError(error).body
												: undefined,
									}),
								}),
						},
					}),
			});
		},
		[detachProduct, attachProduct, id, name],
	);

	const actions = useMemo<StudioAction[]>(() => {
		if (state === undefined) return [];
		const found: StudioAction[] = [];
		if (writable) {
			found.push(
				{
					id: "benefit.edit",
					label: "Edit benefit",
					group: "This page",
					hotkey: EDIT_HOTKEY,
					keywords: ["update", "change", "rename", "properties", "metadata"],
					run: () => setEditing(true),
				},
				state === "active"
					? {
							id: "benefit.deactivate",
							label: "Deactivate benefit",
							group: "This page",
							keywords: ["disable", "pause", "inactive"],
							run: () => runSetActive(false),
						}
					: {
							id: "benefit.activate",
							label: "Activate benefit",
							group: "This page",
							keywords: ["enable", "resume", "active"],
							run: () => runSetActive(true),
						},
				{
					id: "benefit.attach-product",
					label: "Attach benefit to product…",
					group: "This page",
					keywords: ["link", "product", "include"],
					run: () => setAttaching(true),
				},
			);
			if (!held) {
				found.push({
					id: "benefit.delete",
					label: "Delete benefit…",
					group: "This page",
					keywords: ["remove"],
					run: () => setRemoving(true),
				});
			}
		}
		found.push({
			id: "benefit.database",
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
	}, [state, writable, held, runSetActive, navigate, id]);
	useRegisterActions(actions);

	const back = (
		<DetailBackLink to="/benefits" search={initialBenefitsSearch}>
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

	const { products, grantCounts, grants, files, events } = detail.data;
	const current = detail.data.benefit;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const totalGrants = benefitGrantStatusSchema.options.reduce(
		(sum, status) => sum + grantCounts[status],
		0,
	);
	const grantSummary = (["GRANTED", "PENDING", "FAILED", "REVOKED"] as const)
		.map(
			(status) =>
				`${BENEFIT_GRANT_STATUS_LABELS[status]} ${COUNT.format(grantCounts[status])}`,
		)
		.join(" · ");

	const secondary: DetailAction[] = [];
	const menu: DetailMenuItem[] = [];
	if (live) {
		secondary.push(
			{
				id: "edit",
				label: "Edit",
				name: "Edit benefit",
				icon: <Pencil size={13} aria-hidden="true" data-icon="inline-start" />,
				disabledReason: readOnly,
				onSelect: () => setEditing(true),
			},
			current.state === "active"
				? {
						id: "deactivate",
						label: "Deactivate",
						name: `Deactivate ${current.name}`,
						icon: <PowerOff aria-hidden="true" data-icon="inline-start" />,
						disabledReason: readOnly,
						pending: setActive.isPending,
						onSelect: () => runSetActive(false),
					}
				: {
						id: "activate",
						label: "Activate",
						name: `Activate ${current.name}`,
						icon: <Power aria-hidden="true" data-icon="inline-start" />,
						disabledReason: readOnly,
						pending: setActive.isPending,
						onSelect: () => runSetActive(true),
					},
			{
				id: "attach",
				label: "Attach to product",
				name: `Attach ${current.name} to a product`,
				disabledReason: readOnly,
				onSelect: () => setAttaching(true),
			},
		);
	}
	menu.push({
		id: "database",
		label: "Open in database",
		render: (
			<Link
				to="/database/$table"
				params={{ table: TABLE }}
				search={databaseSearch(current.id)}
			/>
		),
	});
	if (live) {
		menu.push({
			id: "delete",
			label: "Delete benefit…",
			destructive: true,
			disabledReason:
				readOnly ??
				(held
					? current.state === "active"
						? HELD_WHILE_ACTIVE
						: HELD_WHILE_INACTIVE
					: null),
			onSelect: () => setRemoving(true),
		});
	}

	const pendingDetach =
		detach.isPending && detach.variables !== undefined
			? detach.variables.productId
			: null;
	const productColumns = live
		? [
				...PRODUCT_COLUMNS,
				detachColumn({
					pendingId: pendingDetach,
					readOnly,
					onDetach: runDetach,
				}),
			]
		: PRODUCT_COLUMNS;
	const yet = current.state === "deleted" ? "" : " yet";

	return (
		<DetailPage title={current.name} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={current.name}
				status={
					<>
						<BenefitStateBadge state={current.state} />
						<BenefitTypeBadge type={current.type} />
					</>
				}
				meta={[
					<DetailStamp key="slug" title="Slug">
						<span className="domain-cell--mono" translate="no">
							{current.slug}
						</span>
					</DetailStamp>,
					<CreatedStamp key="created" iso={current.createdAt} />,
				]}
				id={current.id}
				idSubject="benefit ID"
				actions={
					<DetailActions
						menuLabel="More benefit actions"
						secondary={secondary}
						menu={menu}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field label="Type" value={benefitTypeLabel(current.type)} />
					<Field label="Slug" value={current.slug} mono />
					<Field label="Description" value={current.description} span="full" />
					<Field label="Created" value={timeValue(current.createdAt)} />
					<Field
						label="Updated"
						value={timeValue(current.updatedAt)}
						hideWhenNull
					/>
					<Field
						label="Deleted"
						value={timeValue(current.deletedAt)}
						hideWhenNull
					/>
				</FieldGrid>
				<h3 className="domain-card__subtitle">Properties</h3>
				<BenefitPropertiesList
					type={current.type}
					properties={current.properties}
				/>
			</Card>

			<RelatedCard
				title="Products"
				columns={productColumns}
				rows={products}
				empty={`No product includes this benefit${yet}.`}
				busy={detach.isPending}
			/>

			<RelatedCard
				title="Grants"
				columns={GRANT_COLUMNS}
				rows={grants}
				limit={DETAIL_RELATED_LIMIT}
				total={totalGrants}
				summary={grantSummary}
				empty={`No customer has received this benefit${yet}.`}
				viewAll={
					<Link
						to="/benefit-grants"
						search={{ ...initialBenefitGrantsSearch, benefit: current.id }}
						className="domain-field__link"
						aria-label="View all grants"
					>
						View all
					</Link>
				}
			/>

			{current.type === "FILE_DOWNLOADS" ? (
				<RelatedCard
					title="Files"
					columns={FILE_COLUMNS}
					rows={files}
					empty={`No files uploaded${yet}.`}
				/>
			) : null}

			<TimelineCard
				events={events}
				record="benefit"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "benefit",
							objectId: physicalId(current.id),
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
				sections={[{ label: "Metadata", value: current.metadata }]}
			/>

			{live ? (
				<>
					<BenefitEditSheet
						benefit={current}
						open={editing}
						onOpenChange={setEditing}
					/>
					<BenefitAttachProductSheet
						benefit={current}
						attached={products.map((product) => product.id)}
						open={attaching}
						onOpenChange={setAttaching}
					/>
					<BenefitDeleteDialog
						benefit={current}
						open={removing}
						onOpenChange={setRemoving}
						onDeleted={() => {
							setDeleted(true);
							void navigate({ to: "/benefits", search: initialBenefitsSearch });
						}}
					/>
				</>
			) : null}
		</DetailPage>
	);
};
