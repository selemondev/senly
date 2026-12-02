import { Button } from "@senly/ui/react/button";
import {
	Field as FormField,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/react/sheet";
import { toast } from "@senly/ui/react/toast";
import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useLocation } from "@tanstack/react-router";
import { Archive, CopyPlus, Pencil, Plus, Unlink } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	BillingInterval,
	PriceSummary,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { CountCell, EmptyCell } from "../../components/cells";
import {
	DetailActions,
	runMenuMutation,
} from "../../components/detail-actions";
import type { MenuMutation } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	KeyFacts,
	MetadataCard,
	RawDataCard,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { EVENT_TABLE_COLUMNS } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { SheetError } from "../../components/sheet-error";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { useWriteDialog } from "../../components/use-write-dialog";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { explainDomainError } from "../../lib/domain-errors";
import { formatMoney, shortId } from "../../lib/domain-format";
import {
	studioQueryKeys,
	useAttachBenefitProduct,
	useDetachBenefitProduct,
	useProduct,
	useUnarchiveProduct,
} from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { BenefitPicker } from "../benefits/benefit-picker";
import { BenefitStateBadge, benefitTypeLabel } from "../benefits/state";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";

import "../domain.css";
import "./products.css";
import { duplicatePriceForm } from "../prices/price-form";
import type { PriceFormValues } from "../prices/price-form";
import { priceStatus, PriceStatusBadge } from "../prices/status";
import {
	PartialPriceAlert,
	PriceArchiveDialog,
	PriceCreateSheet,
} from "../prices/write";
import type { PartialPrice } from "../prices/write";
import { initialProductsSearch } from "./search";
import {
	ProductArchiveDialog,
	ProductDeleteDialog,
	ProductEditDialog,
} from "./write";
import { productDeleteBlock } from "./write-form";

const route = getRouteApi("/products/$id");

const TABLE = "products";

const COUNT = new Intl.NumberFormat("en-US");

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };
const CREATE_PRICE_HOTKEY: RawHotkeyChord = { key: "P" };

export const PRICING_MODEL_LABELS: Record<PricingModel, string> = {
	FLAT: "Standard",
	PER_UNIT: "Per unit",
	PACKAGE: "Package",
	TIERED: "Graduated",
	VOLUME: "Volume",
};

const INTERVAL_NAMES: Record<BillingInterval, [string, string]> = {
	DAY: ["day", "days"],
	WEEK: ["week", "weeks"],
	MONTH: ["month", "months"],
	YEAR: ["year", "years"],
};

export const formatPriceAmount = (price: PriceSummary): string => {
	if (price.model === "TIERED" || price.model === "VOLUME")
		return PRICING_MODEL_LABELS[price.model];
	if (price.unitAmount === null) return "—";
	const amount = formatMoney(price.unitAmount, price.currency);
	if (price.model === "PER_UNIT") return `${amount} per unit`;
	if (price.model === "PACKAGE") return `${amount} per package`;
	return amount;
};

export const priceHeadline = (price: PriceSummary): string => {
	const amount = formatPriceAmount(price);
	if (price.type === "ONE_TIME" || price.billingInterval === null) {
		return amount;
	}
	const [one, many] = INTERVAL_NAMES[price.billingInterval];
	const count = price.billingIntervalCount ?? 1;
	return count === 1 ? `${amount} / ${one}` : `${amount} / ${count} ${many}`;
};

export const formatBilling = (price: PriceSummary): string => {
	if (price.type === "ONE_TIME") return "One-time";
	let period: string | null = null;
	if (price.billingInterval !== null) {
		const [one, many] = INTERVAL_NAMES[price.billingInterval];
		const count = price.billingIntervalCount ?? 1;
		period = count === 1 ? `every ${one}` : `every ${count} ${many}`;
	}
	if (price.type === "METERED") {
		return period === null ? "Metered" : `Metered, ${period}`;
	}
	return period === null
		? "Recurring"
		: `${period.charAt(0).toUpperCase()}${period.slice(1)}`;
};

export const formatPriceMoney = (price: PriceSummary): string => {
	if (price.model === "TIERED" || price.model === "VOLUME")
		return PRICING_MODEL_LABELS[price.model];
	return price.unitAmount === null
		? "—"
		: formatMoney(price.unitAmount, price.currency);
};

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 8 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [
		{ kind: "table", title: "Prices", rows: 3 },
		{ kind: "table", title: "Benefits", rows: 2 },
		{ kind: "table", title: "Events", rows: 3 },
	],
};

type BenefitRow = RelatedRow<"products.benefits">;

const BENEFIT_COLUMNS = withIdColumn(
	withSortKeys<BenefitRow>(
		[
			{
				id: "name",
				header: "Name",
				kind: "text",
				priority: 1,
				required: true,
				cell: (benefit) => (
					<Link
						to="/benefits/$id"
						params={{ id: benefit.id }}
						className="domain-row-link"
						title={`Open ${benefit.id}`}
					>
						{benefit.name}
					</Link>
				),
			},
			{
				id: "type",
				header: "Type",
				kind: "text",
				priority: 2,
				className: "domain-cell--muted",
				cell: (benefit) => benefitTypeLabel(benefit.type),
			},
			{
				id: "status",
				header: "Status",
				kind: "status",
				priority: 1,
				cell: (benefit) => <BenefitStateBadge state={benefit.state} />,
			},
			{
				id: "granted",
				header: "Granted",
				kind: "count",
				priority: 3,
				hiddenByDefault: true,
				cell: (benefit) => <CountCell value={benefit.grantedCount} />,
			},
			{
				id: "created",
				header: "Created",
				kind: "datetime",
				priority: 3,
				cell: (benefit) => <TimeCell iso={benefit.createdAt} />,
			},
		],
		{ name: "name", created: "created" },
	),
	(benefit) => benefit.id,
);

const benefitColumns = ({
	readOnly,
	detachingId,
	onDetach,
}: {
	readOnly: boolean;
	detachingId: string | null;
	onDetach: (benefit: BenefitRow) => void;
}): ReadonlyArray<RelatedColumn<BenefitRow>> => [
	...BENEFIT_COLUMNS,
	{
		id: "actions",
		header: "Actions",
		kind: "text",
		priority: 1,
		hideHeader: true,
		className: "domain-cell--actions",
		cell: (benefit) => {
			const detaching = detachingId === benefit.id;
			const label = readOnly
				? disabledActionLabel(`Detach ${benefit.name}`, READ_ONLY_REASON)
				: `Detach ${benefit.name}`;
			return (
				<span className="domain-cell__actions">
					<Button
						variant="ghost"
						size="icon-sm"
						pending={detaching}
						disabled={readOnly || detachingId !== null}
						focusableWhenDisabled
						aria-label={label}
						title={label}
						onClick={() => onDetach(benefit)}
					>
						<Unlink aria-hidden="true" />
					</Button>
				</span>
			);
		},
	},
];

const PICK_BENEFIT = "Choose a benefit.";

const ProductBenefitAttachSheet = ({
	product,
	attached,
	open,
	onOpenChange,
}: {
	product: { id: string; name: string };
	attached: ReadonlyArray<string>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const attach = useAttachBenefitProduct(client, open ? "inline" : "toast");
	const [benefitId, setBenefitId] = useState<string | null>(null);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: benefitId !== null,
		values: benefitId,
		check: (next): string | undefined =>
			next === null ? PICK_BENEFIT : undefined,
		noErrors: undefined,
		resetRequests: attach.reset,
		clearForm: () => setBenefitId(null),
	});
	const { errors: error, setErrors: setError, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);

	const submit = (): void => {
		if (pending) return;
		if (benefitId === null) {
			setError(PICK_BENEFIT);
			body.current?.querySelector<HTMLElement>('[name="benefit"]')?.focus();
			return;
		}
		setError(undefined);
		dialog.submitted();
		attach.mutate(
			{ benefitId, productId: product.id },
			{
				onSuccess: (detail) => {
					toast.success({
						title: "Benefit attached",
						description: `${detail.benefit.name} · ${product.name}`,
					});
					dialog.succeeded();
				},
				onError: () => dialog.failed(),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Attach benefit</SheetTitle>
					<SheetDescription>
						{`Adds the chosen benefit to ${product.name}.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<FormField name="benefit" invalid={error !== undefined}>
							<FieldLabel>Benefit</FieldLabel>
							<BenefitPicker
								name="benefit"
								label="Benefit"
								placeholder="Search benefits by name or slug"
								value={benefitId}
								invalid={error !== undefined}
								disabled={pending}
								exclude={attached}
								onValueChange={(id) => {
									setBenefitId(id);
									if (id !== null) setError(undefined);
								}}
							/>
							<FieldError match={error !== undefined}>{error}</FieldError>
						</FormField>
					</div>
					<SheetError error={attach.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Attach benefit
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

type PriceRowActions = {
	readOnly: boolean;
	readingId: string | null;
	onDuplicate: (price: PriceSummary) => void;
	onArchive: (price: PriceSummary) => void;
};

const PRICE_COLUMNS: ReadonlyArray<DomainColumn<PriceSummary>> = [
	{
		id: "price",
		header: "Price",
		kind: "money",
		priority: 1,
		required: true,
		cell: (price) => (
			<Link
				to="/prices/$id"
				params={{ id: price.id }}
				className="domain-row-link"
				title={`Open ${price.id}`}
			>
				{formatPriceMoney(price)}
			</Link>
		),
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		className: "domain-cell--muted",
		cell: formatBilling,
	},
	{
		id: "model",
		header: "Model",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (price) => PRICING_MODEL_LABELS[price.model],
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (price) => <PriceStatusBadge price={price} />,
	},
	{
		id: "default",
		header: "Default",
		kind: "status",
		priority: 2,
		cell: (price) =>
			price.isDefault ? (
				<StatusBadge tone="neutral">Default</StatusBadge>
			) : (
				<EmptyCell />
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (price) => <TimeCell iso={price.createdAt} />,
	},
];

const PRICE_TABLE_COLUMNS = withIdColumn(
	withSortKeys(PRICE_COLUMNS, {
		price: "amount",
		billing: "type",
		created: "created",
	}),
	(price) => price.id,
);

const priceActionsColumn = ({
	readOnly,
	readingId,
	onDuplicate,
	onArchive,
}: PriceRowActions): DomainColumn<PriceSummary> => ({
	id: "actions",
	header: "Actions",
	kind: "text",
	priority: 1,
	hideHeader: true,
	className: "domain-cell--actions",
	cell: (price) => {
		const reading = readingId === price.id;
		const named = `${formatPriceAmount(price)} · ${formatBilling(price)} (${shortId(price.id)})`;
		const label = (action: string): string =>
			readOnly
				? disabledActionLabel(`${action} ${named}`, READ_ONLY_REASON)
				: `${action} ${named}`;
		return (
			<span className="domain-cell__actions">
				<Button
					variant="ghost"
					size="icon-sm"
					pending={reading}
					disabled={readOnly}
					aria-label={label("Duplicate")}
					title={label("Duplicate")}
					onClick={() => onDuplicate(price)}
				>
					<CopyPlus aria-hidden="true" />
				</Button>
				{priceStatus(price) !== "archived" ? (
					<Button
						variant="ghost"
						size="icon-sm"
						disabled={readOnly}
						aria-label={label("Archive")}
						title={label("Archive")}
						onClick={() => onArchive(price)}
					>
						<Archive aria-hidden="true" />
					</Button>
				) : null}
			</span>
		);
	},
});

export const ProductDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const detail = useProduct(client, id, !deleted);
	const unarchive = useUnarchiveProduct(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const [editing, setEditing] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [attachingBenefit, setAttachingBenefit] = useState(false);
	const detach = useDetachBenefitProduct(client);
	const reattach = useAttachBenefitProduct(client, "caller");
	const benefitActions = useRef<HTMLDivElement>(null);
	const queryClient = useQueryClient();
	const landing = useLocation({ select: (location) => location.state });
	const [adding, setAdding] = useState(false);
	const [prefill, setPrefill] = useState<PriceFormValues | undefined>();
	const [archiveTarget, setArchiveTarget] = useState<PriceSummary | null>(null);
	const [archivingPrice, setArchivingPrice] = useState(false);
	const [partial, setPartial] = useState<{
		partial: PartialPrice;
		makeDefault: boolean;
	} | null>(null);
	const readPrice = useMutation({
		mutationFn: (priceId: string) =>
			queryClient.fetchQuery({
				queryKey: studioQueryKeys.domain.price(client.id, priceId),
				queryFn: ({ signal }) => client.getPrice(priceId, signal),
				staleTime: 5_000,
			}),
	});
	const loaded =
		detail.error === null && !handshake.readOnly ? detail.data : undefined;
	const writable = loaded !== undefined;
	const archivable = loaded?.product.active === true;
	const { mutateAsync: unarchiveProduct, isPending: unarchiving } = unarchive;
	const unarchiveName = detail.data?.product.name;
	const activePriceCount =
		detail.data?.prices.filter((price) => price.active).length ?? 0;
	const unarchivable = loaded?.product.active === false && !unarchiving;
	const restore = useMemo<MenuMutation>(
		() => ({
			run: async () => {
				await unarchiveProduct();
			},
			pending: unarchiving,
			loading: { title: "Unarchiving product", description: unarchiveName },
			success: {
				title: "Product unarchived",
				description:
					activePriceCount === 0
						? "It has no active prices."
						: activePriceCount === 1
							? "Its price sells again."
							: `Its ${activePriceCount} prices sell again.`,
			},
			failure: "Couldn't unarchive product",
		}),
		[unarchiveProduct, unarchiving, unarchiveName, activePriceCount],
	);
	const deletable =
		loaded !== undefined &&
		productDeleteBlock(loaded.product, loaded.prices) === null;
	const actions = useMemo<StudioAction[]>(() => {
		if (!writable) return [];
		const pageActions: StudioAction[] = [
			{
				id: "product.edit",
				label: "Edit product",
				group: "This page",
				hotkey: EDIT_HOTKEY,
				keywords: ["update", "change"],
				run: () => setEditing(true),
			},
			{
				id: "product.create_price",
				label: "Create price",
				group: "This page",
				hotkey: CREATE_PRICE_HOTKEY,
				keywords: ["add", "new", "price"],
				run: () => {
					setPrefill(undefined);
					setAdding(true);
				},
			},
		];
		if (archivable) {
			pageActions.push({
				id: "product.archive",
				label: "Archive product…",
				group: "This page",
				keywords: ["deactivate", "retire"],
				run: () => setArchiving(true),
			});
		}
		if (unarchivable) {
			pageActions.push({
				id: "product.unarchive",
				label: "Unarchive product",
				group: "This page",
				keywords: ["restore", "reactivate"],
				run: () => runMenuMutation(restore),
			});
		}
		if (deletable) {
			pageActions.push({
				id: "product.delete",
				label: "Delete product…",
				group: "This page",
				keywords: ["remove"],
				run: () => setRemoving(true),
			});
		}
		pageActions.push({
			id: "product.attach_benefit",
			label: "Attach benefit",
			group: "This page",
			keywords: ["add", "benefit", "entitlement"],
			run: () => setAttachingBenefit(true),
		});
		return pageActions;
	}, [writable, archivable, unarchivable, restore, deletable]);
	useRegisterActions(actions);

	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const readingId = readPrice.isPending ? (readPrice.variables ?? null) : null;
	const { mutate: readFullPrice } = readPrice;
	const actionsColumn = useMemo(
		() =>
			priceActionsColumn({
				readOnly: handshake.readOnly,
				readingId,
				onDuplicate: (price) => {
					readFullPrice(price.id, {
						onSuccess: (full) => {
							setPrefill(duplicatePriceForm(full));
							setAdding(true);
						},
					});
				},
				onArchive: (price) => {
					setArchiveTarget(price);
					setArchivingPrice(true);
				},
			}),
		[handshake.readOnly, readingId, readFullPrice],
	);
	const columns = useMemo(
		() => [...PRICE_TABLE_COLUMNS, actionsColumn],
		[actionsColumn],
	);
	const detachingId = detach.isPending
		? (detach.variables?.benefitId ?? null)
		: null;
	const { mutate: detachBenefit } = detach;
	const { mutateAsync: reattachBenefit } = reattach;
	const productName = detail.data?.product.name ?? "";
	const benefitTableColumns = useMemo(
		() =>
			benefitColumns({
				readOnly: handshake.readOnly,
				detachingId,
				onDetach: (benefit) => {
					const link = { benefitId: benefit.id, productId: id };
					const description = `${benefit.name} · ${productName}`;
					detachBenefit(link, {
						onSuccess: () => {
							toast.success({
								title: "Benefit detached",
								description,
								action: {
									label: "Undo",
									onClick: () =>
										void toast.promise(reattachBenefit(link), {
											loading: { title: "Reattaching benefit", description },
											success: { title: "Benefit reattached", description },
											error: (error) => ({
												title: "Couldn't reattach benefit",
												description:
													error instanceof Error
														? explainDomainError(error).body
														: undefined,
											}),
										}),
								},
							});
							benefitActions.current
								?.querySelector<HTMLButtonElement>("button")
								?.focus();
						},
					});
				},
			}),
		[
			handshake.readOnly,
			detachingId,
			detachBenefit,
			reattachBenefit,
			id,
			productName,
		],
	);

	const back = (
		<DetailBackLink to="/products" search={initialProductsSearch}>
			Products
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Products"
				notFound="unknown_product"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { product, prices, benefits, subscriptionCount } = detail.data;
	const hasListing =
		product.url !== null ||
		product.marketingFeatures.length > 0 ||
		product.images.length > 0 ||
		product.shippable !== null ||
		product.packageDimensions !== null;
	const deleteBlock = productDeleteBlock(product, prices);
	const good = product.type === "good";
	const landingPartial =
		landing.pricePartial === undefined
			? null
			: { partial: landing.pricePartial, makeDefault: true };
	const shownPartial = partial ?? landingPartial;

	const settleLanding = (): void => {
		if (landing.pricePartial === undefined) return;
		void navigate({
			to: "/products/$id",
			params: { id },
			replace: true,
			state: (previous) => ({ ...previous, pricePartial: undefined }),
		});
	};

	const createPrice = (): void => {
		setPrefill(undefined);
		setAdding(true);
	};

	const createPriceButton = (
		<DetailActions
			menuLabel="More price actions"
			secondary={[
				{
					id: "create-price",
					label: "Create price",
					icon: <Plus aria-hidden="true" data-icon="inline-start" />,
					disabledReason: readOnly,
					onSelect: createPrice,
				},
			]}
		/>
	);

	return (
		<DetailPage
			title={product.name}
			section="Products"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					title={product.name}
					recordType="Product"
					status={
						<StatusBadge tone={product.active ? "positive" : "neutral"}>
							{product.active ? "Active" : "Archived"}
						</StatusBadge>
					}
					createdAt={product.createdAt}
					updatedAt={product.updatedAt}
					id={product.id}
					idSubject="product ID"
					actions={
						<DetailActions
							menuLabel="More product actions"
							secondary={[
								{
									id: "edit",
									label: "Edit",
									name: "Edit product",
									icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
									disabledReason: readOnly,
									onSelect: () => setEditing(true),
								},
							]}
							menu={[
								...(product.active
									? []
									: [
											{
												id: "unarchive",
												label: "Unarchive product",
												disabledReason: readOnly,
												mutation: restore,
											},
										]),
								...(product.active
									? [
											{
												id: "archive",
												label: "Archive product…",
												disabledReason: readOnly,
												onSelect: () => setArchiving(true),
											},
										]
									: []),
								openInDatabaseMenuItem({ table: TABLE, id: product.id }),
								{
									id: "delete",
									label: "Delete product…",
									destructive: true,
									disabledReason: readOnly ?? deleteBlock,
									onSelect: () => setRemoving(true),
								},
							]}
						/>
					}
				/>
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{ label: "Description", value: product.description },
							{
								label: "Type",
								value: product.type === null ? null : good ? "Good" : "Service",
							},
							{
								label: "Subscriptions",
								value: COUNT.format(subscriptionCount),
							},
							{
								label: "VAT rate",
								value:
									product.tax === null || product.tax === 0
										? "None"
										: `${product.tax}%`,
							},
						]}
					>
						<details className="product-extras" open={hasListing}>
							<summary className="product-extras__summary">
								{hasListing
									? "Listing and shipping"
									: "Listing and shipping (empty)"}
							</summary>
							<FieldGrid>
								<Field
									label="URL"
									truncate
									title={product.url ?? undefined}
									value={
										product.url === null ? null : (
											<a
												className="domain-field__link"
												href={product.url}
												target="_blank"
												rel="noreferrer"
											>
												{product.url}
											</a>
										)
									}
								/>
								{good ? (
									<>
										<Field
											label="Shippable"
											value={
												product.shippable === null
													? null
													: product.shippable
														? "Yes"
														: "No"
											}
										/>
										<Field
											label="Package dimensions"
											value={
												product.packageDimensions === null
													? null
													: `Height ${product.packageDimensions.height}, length ${product.packageDimensions.length}, width ${product.packageDimensions.width}, weight ${product.packageDimensions.weight}`
											}
										/>
									</>
								) : null}
								<Field
									label="Marketing features"
									value={
										product.marketingFeatures.length === 0 ? null : (
											<ul className="domain-field__list">
												{product.marketingFeatures.map((feature, index) => (
													<li key={index}>{feature.name}</li>
												))}
											</ul>
										)
									}
								/>
								<Field
									label="Images"
									value={
										product.images.length === 0 ? null : (
											<ul className="domain-field__list">
												{product.images.map((image) => (
													<li
														key={image}
														className="domain-field__value--truncate"
													>
														<a
															className="domain-field__link"
															href={image}
															title={image}
															target="_blank"
															rel="noreferrer"
														>
															{image}
														</a>
													</li>
												))}
											</ul>
										)
									}
								/>
							</FieldGrid>
						</details>
					</KeyFacts>

					<MetadataCard metadata={product.metadata} />
				</>
			}
			main={
				<>
					{shownPartial === null ? null : (
						<PartialPriceAlert
							key={shownPartial.partial.priceId}
							partial={shownPartial.partial}
							makeDefault={shownPartial.makeDefault}
							productId={product.id}
							onResolved={() => {
								if (partial === null) settleLanding();
								else setPartial(null);
							}}
						/>
					)}

					<RelatedPagedTable
						relation="products.prices"
						parentId={product.id}
						title="Prices"
						noun="prices"
						columns={columns}
						actions={createPriceButton}
						stickyLastColumn
					/>

					<RelatedPagedTable
						relation="products.benefits"
						parentId={product.id}
						title="Benefits"
						noun="benefits"
						columns={benefitTableColumns}
						stickyLastColumn
						actions={
							<div ref={benefitActions}>
								<DetailActions
									menuLabel="More benefit actions"
									secondary={[
										{
											id: "attach-benefit",
											label: "Attach benefit",
											icon: (
												<Plus aria-hidden="true" data-icon="inline-start" />
											),
											disabledReason: readOnly,
											onSelect: () => setAttachingBenefit(true),
										},
									]}
								/>
							</div>
						}
					/>

					<RelatedPagedTable
						relation="products.events"
						parentId={product.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard table={TABLE} id={product.id} record={product} />

					<ProductEditDialog
						product={product}
						defaultPriceOptions={prices
							.filter((price) => price.active || price.isDefault)
							.map((price) => ({
								id: price.id,
								label: `${formatPriceAmount(price)} · ${formatBilling(price)}`,
							}))}
						open={editing}
						onOpenChange={setEditing}
					/>

					<ProductArchiveDialog
						product={product}
						priceCount={activePriceCount}
						open={archiving}
						onOpenChange={setArchiving}
					/>

					<ProductDeleteDialog
						product={product}
						open={removing}
						onOpenChange={setRemoving}
						onDeleted={() => {
							setDeleted(true);
							void navigate({ to: "/products", search: initialProductsSearch });
						}}
					/>

					<PriceCreateSheet
						productId={product.id}
						prefill={prefill}
						open={adding}
						onOpenChange={setAdding}
						onCreated={(result, makeDefault) => {
							if ("partial" in result) {
								setPartial({ partial: result.partial, makeDefault });
							}
						}}
					/>

					{archiveTarget === null ? null : (
						<PriceArchiveDialog
							price={archiveTarget}
							open={archivingPrice}
							onOpenChange={setArchivingPrice}
						/>
					)}

					<ProductBenefitAttachSheet
						product={product}
						attached={benefits.map((benefit) => benefit.id)}
						open={attachingBenefit}
						onOpenChange={setAttachingBenefit}
					/>
				</>
			}
		/>
	);
};
