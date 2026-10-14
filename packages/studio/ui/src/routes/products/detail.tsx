import { Alert, AlertDescription } from "@senly/ui/alert";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Field as FormField, FieldError, FieldLabel } from "@senly/ui/field";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { toast } from "@senly/ui/toast";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useLocation } from "@tanstack/react-router";
import {
	Archive,
	Copy,
	LoaderCircle,
	Pencil,
	Plus,
	TriangleAlert,
	Unlink,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	BillingInterval,
	PriceSummary,
	PricingModel,
	ProductDetail,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import { RelatedCard, TimelineCard } from "../../components/related-cards";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import {
	disabledActionLabel,
	physicalId,
	READ_ONLY_REASON,
} from "../../lib/detail-copy";
import { formatMoney, shortId, statusTone } from "../../lib/domain-format";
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
import { DomainErrorPanel } from "../customers/errors";
import { DiscardGuard } from "../customers/write";
import { initialEventsSearch } from "../events/search";

import "../domain.css";
import { duplicatePriceForm } from "../prices/price-form";
import type { PriceFormValues } from "../prices/price-form";
import {
	PartialPriceAlert,
	PriceArchiveDialog,
	PriceCreateSheet,
	SubmitButton,
} from "../prices/write";
import type { PartialPrice } from "../prices/write";
import { initialProductsSearch } from "./search";
import {
	ProductArchiveDialog,
	ProductDeleteDialog,
	ProductEditDialog,
} from "./write";

const route = getRouteApi("/products/$id");

const EDIT_HOTKEY: RawHotkey = { key: "E" };
const CREATE_PRICE_HOTKEY: RawHotkey = { key: "P" };

/** The Stripe names for the SDK's pricing models. */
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

/** Tiered models have no unit amount in the summary, so they show the model's name instead. */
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

/** Money only, so column amounts align on their trailing edge; tiered prices show the model's name. */
export const formatPriceMoney = (price: PriceSummary): string => {
	if (price.model === "TIERED" || price.model === "VOLUME")
		return PRICING_MODEL_LABELS[price.model];
	return price.unitAmount === null
		? "—"
		: formatMoney(price.unitAmount, price.currency);
};

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Prices", rows: 3 },
	{ kind: "table", title: "Benefits", rows: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
	{ kind: "json", title: "Metadata" },
];

type ProductBenefit = ProductDetail["benefits"][number];

const benefitColumns = ({
	readOnly,
	detachingId,
	onDetach,
}: {
	readOnly: boolean;
	detachingId: string | null;
	onDetach: (benefit: ProductBenefit) => void;
}): ReadonlyArray<DomainColumn<ProductBenefit>> => [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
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
						disabled={readOnly || detachingId !== null}
						focusableWhenDisabled
						aria-busy={detaching}
						aria-label={label}
						title={label}
						onClick={() => onDetach(benefit)}
					>
						{detaching ? (
							<LoaderCircle className="domain-spin" aria-hidden="true" />
						) : (
							<Unlink aria-hidden="true" />
						)}
					</Button>
				</span>
			);
		},
	},
];

const PICK_BENEFIT = "Pick a benefit.";

/** A refusal stays in the sheet with the chosen benefit. */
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
	const attach = useAttachBenefitProduct(client);
	const [benefitId, setBenefitId] = useState<string | null>(null);
	const [error, setError] = useState<string | undefined>(undefined);
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	const { reset } = attach;

	useEffect(() => {
		if (open) reset();
	}, [open, reset]);

	const pending = attach.isPending;

	const clear = (): void => {
		setBenefitId(null);
		setError(undefined);
	};

	const submit = (): void => {
		if (pending) return;
		if (benefitId === null) {
			setError(PICK_BENEFIT);
			body.current?.querySelector<HTMLElement>('[name="benefit"]')?.focus();
			return;
		}
		setError(undefined);
		attach.mutate(
			{ benefitId, productId: product.id },
			{
				onSuccess: (detail) => {
					toast({
						title: "Benefit attached",
						description: `${detail.benefit.name} · ${product.name}`,
					});
					clear();
					onOpenChange(false);
				},
			},
		);
	};

	const discard = (): void => {
		setDiscarding(false);
		clear();
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (benefitId !== null) {
			setDiscarding(true);
			return;
		}
		clear();
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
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
					{attach.error === null ? null : (
						<DomainErrorPanel error={attach.error} showBack={false} />
					)}
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						Attach benefit
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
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

const priceColumns = (
	defaultPriceId: string | null,
): ReadonlyArray<DomainColumn<PriceSummary>> => [
	{
		id: "price",
		header: "Price",
		kind: "money",
		priority: 1,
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
		cell: (price) => {
			// Archived outranks inactive: an archived price is also inactive.
			const status =
				price.archivedAt !== null
					? "Archived"
					: price.active
						? "Active"
						: "Inactive";
			return (
				<StatusCell>
					<StatusBadge tone={statusTone(status)}>{status}</StatusBadge>
					{price.id === defaultPriceId ? (
						<StatusBadge tone="neutral">Default</StatusBadge>
					) : null}
				</StatusCell>
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (price) => <TimeCell iso={price.createdAt} />,
	},
];

/** An archived price is final, so its row offers Duplicate alone. */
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
		// Tiered prices share an amount cell, so the id tells rows apart by ear.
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
					disabled={readOnly || reading}
					aria-busy={reading}
					aria-label={label("Duplicate")}
					title={label("Duplicate")}
					onClick={() => onDuplicate(price)}
				>
					{reading ? (
						<LoaderCircle className="domain-spin" aria-hidden="true" />
					) : (
						<Copy aria-hidden="true" />
					)}
				</Button>
				{price.archivedAt === null ? (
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
	// Set when the delete lands, so the reader never sees a "No such product" flash.
	const [deleted, setDeleted] = useState(false);
	const detail = useProduct(client, id, !deleted);
	const unarchive = useUnarchiveProduct(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const [editing, setEditing] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [showArchived, setShowArchived] = useState(false);
	const [attachingBenefit, setAttachingBenefit] = useState(false);
	const detach = useDetachBenefitProduct(client);
	const benefitActions = useRef<HTMLDivElement>(null);
	const queryClient = useQueryClient();
	// An unfinished first price rides in the history entry, so its alert survives a reload.
	const landing = useLocation({ select: (location) => location.state });
	const [adding, setAdding] = useState(false);
	const [prefill, setPrefill] = useState<PriceFormValues | undefined>();
	const [archiveTarget, setArchiveTarget] = useState<PriceSummary | null>(null);
	const [archivingPrice, setArchivingPrice] = useState(false);
	const [partial, setPartial] = useState<{
		partial: PartialPrice;
		makeDefault: boolean;
	} | null>(null);
	// Duplicate needs every setting and tier, which the rows lack; a mutation gives a pending state and the shared toast.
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
	const unarchivable = loaded?.product.active === false && !unarchive.isPending;
	const { mutate: unarchiveProduct } = unarchive;
	const restore = useCallback((): void => {
		unarchiveProduct(undefined, {
			onSuccess: () => {
				toast({
					title: "Product unarchived",
					description: "Its prices stay inactive until you activate them.",
				});
			},
		});
	}, [unarchiveProduct]);
	const deletable =
		loaded !== undefined && loaded.prices.every((price) => !price.active);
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
				run: restore,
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
	const defaultPriceId = detail.data?.product.defaultPrice?.id ?? null;
	const columns = useMemo(
		() => [...priceColumns(defaultPriceId), actionsColumn],
		[defaultPriceId, actionsColumn],
	);
	const detachingId = detach.isPending
		? (detach.variables?.benefitId ?? null)
		: null;
	const { mutate: detachBenefit } = detach;
	const benefitTableColumns = useMemo(
		() =>
			benefitColumns({
				readOnly: handshake.readOnly,
				detachingId,
				onDetach: (benefit) => {
					detachBenefit(
						{ benefitId: benefit.id, productId: id },
						{
							onSuccess: () => {
								toast({
									title: "Benefit detached",
									description: benefit.name,
								});
								// The detached row leaves, so focus moves to Attach rather than falling to the page.
								benefitActions.current
									?.querySelector<HTMLButtonElement>("button")
									?.focus();
							},
						},
					);
				},
			}),
		[handshake.readOnly, detachingId, detachBenefit, id],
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
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const {
		product,
		prices,
		archivedPrices,
		archivedPriceCount,
		events,
		benefits,
	} = detail.data;
	const activePrices = prices.filter((price) => price.active).length;
	const rows = showArchived ? [...prices, ...archivedPrices] : prices;
	const good = product.type === "good";
	const landingPartial =
		landing.pricePartial === undefined
			? null
			: // A product create's first price always asked to be the default.
				{ partial: landing.pricePartial, makeDefault: true };
	const shownPartial = partial ?? landingPartial;

	/** Replaced rather than pushed: a settled alert is not a place to go Back to. */
	const settleLanding = (key: "priceError" | "pricePartial"): void => {
		if (landing[key] === undefined) return;
		void navigate({
			to: "/products/$id",
			params: { id },
			replace: true,
			state: (previous) => ({ ...previous, [key]: undefined }),
		});
	};

	const createPrice = (): void => {
		setPrefill(undefined);
		setAdding(true);
	};

	// The same button as the header's, so a read-only reason shows in a tooltip.
	const createPriceButton = (
		<DetailActions
			menuLabel="More price actions"
			secondary={[
				{
					id: "create-price",
					label: "Create price",
					icon: <Plus size={13} aria-hidden="true" data-icon="inline-start" />,
					disabledReason: readOnly,
					onSelect: createPrice,
				},
			]}
		/>
	);

	return (
		<DetailPage title={product.name} section="Products">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={product.name}
				status={
					<StatusBadge tone={product.active ? "positive" : "neutral"}>
						{product.active ? "Active" : "Archived"}
					</StatusBadge>
				}
				meta={[<CreatedStamp key="created" iso={product.createdAt} />]}
				id={product.id}
				idLabel="Copy product id"
				actions={
					<DetailActions
						menuLabel="More product actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit product",
								icon: (
									<Pencil
										size={13}
										aria-hidden="true"
										data-icon="inline-start"
									/>
								),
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
											onSelect: () => {
												if (!unarchive.isPending) restore();
											},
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
							{
								id: "delete",
								label: "Delete product…",
								destructive: true,
								disabledReason:
									readOnly ??
									(activePrices > 0
										? `archive its ${activePrices} active price${activePrices === 1 ? "" : "s"} first`
										: null),
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			{landing.priceError === undefined ? null : (
				<Alert variant="warning" className="price-partial">
					<TriangleAlert aria-hidden="true" />
					<AlertDescription className="price-partial__body">
						<p className="price-partial__message">
							{`Product created. Its price wasn't: ${landing.priceError}`}
						</p>
						<div className="price-partial__actions">{createPriceButton}</div>
					</AlertDescription>
				</Alert>
			)}

			{shownPartial === null ? null : (
				<PartialPriceAlert
					// A new partial is a new job; the last one's progress is not it.
					key={shownPartial.partial.priceId}
					partial={shownPartial.partial}
					makeDefault={shownPartial.makeDefault}
					productId={product.id}
					onResolved={() => {
						if (partial === null) settleLanding("pricePartial");
						else setPartial(null);
					}}
				/>
			)}

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field label="Description" value={product.description} />
					<Field
						label="Type"
						value={product.type === null ? null : good ? "Good" : "Service"}
					/>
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
						label="VAT rate"
						value={
							product.tax === null || product.tax === 0
								? "None"
								: `${product.tax}%`
						}
					/>
					<Field label="Updated" value={timeValue(product.updatedAt)} />
					<Field
						label="Marketing features"
						value={
							product.marketingFeatures.length === 0 ? null : (
								<ul className="domain-field__list">
									{product.marketingFeatures.map((feature, index) => (
										// Feature names need not be unique, so position is the key.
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
										<li key={image} className="domain-field__value--truncate">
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
			</Card>

			<RelatedCard
				title="Prices"
				columns={columns}
				rows={rows}
				empty={
					archivedPriceCount === 0
						? "No prices on this product yet."
						: "Every price on this product is archived."
				}
				actions={createPriceButton}
				stickyLastColumn
				footer={
					archivedPriceCount === 0 ? null : (
						<>
							{showArchived && archivedPriceCount > archivedPrices.length ? (
								<p className="domain-related__cap">
									{`Showing the newest ${archivedPrices.length} of ${archivedPriceCount} archived prices.`}
								</p>
							) : null}
							<Button
								variant="ghost"
								size="sm"
								className="domain-card__toggle"
								aria-expanded={showArchived}
								onClick={() => setShowArchived(!showArchived)}
							>
								{showArchived
									? `Hide archived (${archivedPriceCount})`
									: `Show archived (${archivedPriceCount})`}
							</Button>
						</>
					)
				}
			/>

			<RelatedCard
				title="Benefits"
				columns={benefitTableColumns}
				rows={benefits}
				empty="No benefits on this product yet."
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
										<Plus
											size={13}
											aria-hidden="true"
											data-icon="inline-start"
										/>
									),
									disabledReason: readOnly,
									onSelect: () => setAttachingBenefit(true),
								},
							]}
						/>
					</div>
				}
			/>

			<TimelineCard
				events={events}
				record="product"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "product",
							objectId: physicalId(product.id),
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
				sections={[{ label: "Metadata", value: product.metadata }]}
			/>

			<ProductEditDialog
				product={product}
				defaultPriceOptions={prices
					// The current default stays listed even when inactive, so the select can name it.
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
				priceCount={prices.length}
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
					// A price now exists, so a create's failed first price is moot.
					settleLanding("priceError");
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
		</DetailPage>
	);
};
