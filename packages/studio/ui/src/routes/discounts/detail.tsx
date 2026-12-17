import { CopyButton } from "@senly/ui/react/copy-button";
import { toast } from "@senly/ui/react/toast";
import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Pencil, Power, PowerOff } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	DiscountState,
	DiscountSummary,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { EmptyCell, MoneyCell } from "../../components/cells";
import { CustomerCell } from "../../components/customer-cell";
import { DetailActions } from "../../components/detail-actions";
import { RawDataCard } from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { EVENT_TABLE_COLUMNS } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useDiscount, useUpdateDiscount } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { initialDiscountsSearch } from "./search";
import { DiscountDeleteDialog, DiscountEditSheet } from "./write";

const route = getRouteApi("/discounts/$id");

const TABLE = "discounts";

export const COUNT = new Intl.NumberFormat();

const EDIT_HOTKEY: RawHotkeyChord = { key: "E" };

export const DISCOUNT_STATES: Record<
	DiscountState,
	{ label: string; tone: StatusTone }
> = {
	valid: { label: "Active", tone: "positive" },
	scheduled: { label: "Scheduled", tone: "info" },
	expired: { label: "Expired", tone: "neutral" },
	used_up: { label: "Used up", tone: "neutral" },
	inactive: { label: "Inactive", tone: "neutral" },
};

export const DiscountStateBadge = ({
	state,
}: {
	state: DiscountState;
}): ReactElement => (
	<StatusBadge tone={DISCOUNT_STATES[state].tone}>
		{DISCOUNT_STATES[state].label}
	</StatusBadge>
);

export const redemptionsLabel = (
	discount: Pick<DiscountSummary, "timesRedeemed" | "maxUses">,
): string =>
	discount.maxUses === null
		? COUNT.format(discount.timesRedeemed)
		: `${COUNT.format(discount.timesRedeemed)} / ${COUNT.format(discount.maxUses)}`;

type RedemptionRow = RelatedRow<"discounts.redemptions">;

const redemptionColumnsFor = (
	currency: string | null,
): ReadonlyArray<RelatedColumn<RedemptionRow>> =>
	withIdColumn(
		withSortKeys<RedemptionRow>(
			[
				{
					id: "customer",
					header: "Customer",
					kind: "text",
					priority: 1,
					required: true,
					cell: (redemption) => (
						<CustomerCell
							id={redemption.customerId}
							name={redemption.customerName}
						/>
					),
				},
				{
					id: "discounted",
					header: "Discounted",
					kind: "money",
					priority: 1,
					cell: (redemption) =>
						currency === null ? (
							<span translate="no">
								{COUNT.format(redemption.discountAmount)}
							</span>
						) : (
							<MoneyCell
								amount={redemption.discountAmount}
								currency={currency}
							/>
						),
				},
				{
					id: "invoice",
					header: "Invoice",
					kind: "id",
					priority: 2,
					cell: (redemption) =>
						redemption.invoiceId === null ? (
							<EmptyCell />
						) : (
							<Link
								to="/invoices/$id"
								params={{ id: redemption.invoiceId }}
								className="domain-row-link"
								title={redemption.invoiceId}
							>
								<span className="domain-row-link__id" translate="no">
									{shortId(redemption.invoiceId)}
								</span>
							</Link>
						),
				},
				{
					id: "subscription",
					header: "Subscription",
					kind: "id",
					priority: 2,
					cell: (redemption) =>
						redemption.subscriptionId === null ? (
							<EmptyCell />
						) : (
							<Link
								to="/subscriptions/$id"
								params={{ id: redemption.subscriptionId }}
								className="domain-row-link"
								title={redemption.subscriptionId}
							>
								<span className="domain-row-link__id" translate="no">
									{shortId(redemption.subscriptionId)}
								</span>
							</Link>
						),
				},
				{
					id: "redeemed",
					header: "Redeemed",
					kind: "datetime",
					priority: 2,
					cell: (redemption) => <TimeCell iso={redemption.createdAt} />,
				},
			],
			{ discounted: "amount", redeemed: "created" },
		),
		(redemption) => redemption.id,
		false,
	);

const SKELETON: SkeletonLayout = {
	main: [
		{ kind: "table", title: "Redemptions", rows: 3 },
		{ kind: "table", title: "Events", rows: 3 },
	],
};

export const DiscountDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [deleted, setDeleted] = useState(false);
	const detail = useDiscount(client, id, !deleted);
	const update = useUpdateDiscount(client, id, "toast");
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const writable =
		detail.error === null && detail.data !== undefined && !handshake.readOnly;
	const actions = useMemo<StudioAction[]>(
		() =>
			writable
				? [
						{
							id: "discount.edit",
							label: "Edit discount",
							group: "This page",
							hotkey: EDIT_HOTKEY,
							keywords: ["update", "change", "coupon"],
							run: () => setEditing(true),
						},
						{
							id: "discount.delete",
							label: "Delete discount…",
							group: "This page",
							keywords: ["remove", "coupon"],
							run: () => setRemoving(true),
						},
					]
				: [],
		[writable],
	);
	useRegisterActions(actions);

	const back = (
		<DetailBackLink to="/discounts" search={initialDiscountsSearch}>
			Discounts
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Discounts"
				notFound="unknown_discount"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}

	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { discount, targets } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const toggle = discount.active ? "Deactivate" : "Activate";

	return (
		<DetailPage
			title={discount.code}
			section="Discounts"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Discount"
					title={<span translate="no">{discount.code}</span>}
					status={<DiscountStateBadge state={discount.state} />}
					meta={[
						<DetailStamp key="copy">
							<CopyButton
								value={discount.code}
								subject="discount code"
								aria-label={`Copy discount code ${discount.code}`}
							>
								Copy code
							</CopyButton>
						</DetailStamp>,
					]}
					createdAt={discount.createdAt}
					updatedAt={discount.updatedAt}
					id={discount.id}
					idSubject="discount ID"
					actions={
						<DetailActions
							menuLabel="More discount actions"
							secondary={[
								{
									id: "edit",
									tone: "info",
									label: "Edit",
									name: "Edit discount",
									icon: <Pencil aria-hidden="true" data-icon="inline-start" />,
									disabledReason: readOnly,
									onSelect: () => setEditing(true),
								},
								{
									id: "active",
									tone: discount.active ? "warning" : "success",
									label: toggle,
									name: `${toggle} ${discount.code}`,
									icon: discount.active ? (
										<PowerOff aria-hidden="true" data-icon="inline-start" />
									) : (
										<Power aria-hidden="true" data-icon="inline-start" />
									),
									disabledReason: readOnly,
									pending: update.isPending,
									onSelect: () =>
										update.mutate(
											{ active: !discount.active },
											{
												onSuccess: () =>
													toast.success({
														title: discount.active
															? "Discount deactivated"
															: "Discount activated",
														description: discount.code,
													}),
											},
										),
								},
							]}
							menu={[
								openInDatabaseMenuItem({ table: TABLE, id: discount.id }),
								{
									id: "delete",
									label: "Delete discount…",
									destructive: true,
									disabledReason: readOnly,
									onSelect: () => setRemoving(true),
								},
							]}
						/>
					}
				/>
			}
			main={
				<>
					<RelatedPagedTable
						relation="discounts.redemptions"
						parentId={discount.id}
						title="Redemptions"
						noun="redemptions"
						columns={redemptionColumnsFor(discount.currency)}
					/>

					<RelatedPagedTable
						relation="discounts.events"
						parentId={discount.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard
						table={TABLE}
						id={discount.id}
						record={{ ...discount, targets }}
					/>

					<DiscountEditSheet
						discount={discount}
						open={editing}
						onOpenChange={setEditing}
					/>

					<DiscountDeleteDialog
						discount={discount}
						open={removing}
						onOpenChange={setRemoving}
						onDeleted={() => {
							setDeleted(true);
							void navigate({
								to: "/discounts",
								search: initialDiscountsSearch,
							});
						}}
					/>
				</>
			}
		/>
	);
};
