import { Button } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Ticket, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import {
	benefitFulfillmentStatusSchema,
	benefitGrantStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { BenefitGrantSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { EmptyCell, LinkedRecordCell, TextCell } from "../../components/cells";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { FacetFilter } from "../../components/data-table/facet-filter";
import {
	orderParam,
	SORT_ORDER_DEFAULT,
} from "../../components/data-table/search-fields";
import { SortMenu } from "../../components/data-table/sort-menu";
import type { SortState } from "../../components/data-table/sort-menu";
import { useListColumns } from "../../components/data-table/use-list-columns";
import { ViewMenu } from "../../components/data-table/view-menu";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager, listTotal } from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { shortId } from "../../lib/domain-format";
import { emptyFilterCopy, facetValueText } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useBenefit,
	useBenefitGrantList,
	useFacetCounts,
	useListTotal,
} from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { BenefitPicker } from "../benefits/benefit-picker";
import {
	BENEFIT_DELIVERY_LABELS,
	BENEFIT_DELIVERY_TONES,
	BENEFIT_GRANT_STATUS_LABELS,
	BENEFIT_GRANT_STATUS_TONES,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
} from "../benefits/state";
import { BenefitsTabs } from "../benefits/tabs";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { benefitGrantQueryFromSearch } from "./search";
import type { BenefitGrantsSearch } from "./search";

import "../domain.css";
import "./benefit-grants.css";

const route = getRouteApi("/benefit-grants/");

const STATUS_OPTIONS = benefitGrantStatusSchema.options.map((status) => ({
	value: status,
	label: BENEFIT_GRANT_STATUS_LABELS[status],
	tone: BENEFIT_GRANT_STATUS_TONES[status],
}));

const DELIVERY_OPTIONS = benefitFulfillmentStatusSchema.options.map(
	(status) => ({
		value: status,
		label: BENEFIT_DELIVERY_LABELS[status],
		tone: BENEFIT_DELIVERY_TONES[status],
	}),
);

const GRANT_COLUMNS: ReadonlyArray<DomainColumn<BenefitGrantSummary>> = [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (grant) => (
			<CustomerCell id={grant.customerId} name={grant.customerName} lead />
		),
	},
	{
		id: "benefit",
		header: "Benefit",
		kind: "text",
		priority: 1,
		required: true,
		className: "domain-rows__name",
		title: (grant) => grant.benefitName,
		cell: (grant) => (
			<Link
				to="/benefit-grants/$id"
				params={{ id: grant.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				<span className="domain-cell__clip">{grant.benefitName}</span>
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
		id: "error",
		header: "Error",
		kind: "text",
		priority: 2,
		title: (grant) => grant.error ?? undefined,
		cell: (grant) => <TextCell value={grant.error} clip />,
	},
	{
		id: "source",
		header: "Source",
		kind: "id",
		priority: 3,
		cell: (grant) => {
			if (grant.subscriptionId !== null) {
				return (
					<LinkedRecordCell
						link={{
							to: "/subscriptions/$id",
							params: { id: grant.subscriptionId },
						}}
						id={grant.subscriptionId}
						label={`Subscription ${shortId(grant.subscriptionId)}`}
					/>
				);
			}
			if (grant.paymentIntentId !== null) {
				return (
					<LinkedRecordCell
						link={{
							to: "/payment-intents/$id",
							params: { id: grant.paymentIntentId },
						}}
						id={grant.paymentIntentId}
						label={`Payment ${shortId(grant.paymentIntentId)}`}
					/>
				);
			}
			return <EmptyCell />;
		},
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 3,
		cell: (grant) =>
			grant.fulfillmentStatus === null ? (
				<EmptyCell />
			) : (
				<BenefitDeliveryBadge status={grant.fulfillmentStatus} />
			),
	},
	{
		id: "granted",
		header: "Granted at",
		kind: "datetime",
		priority: 3,
		cell: (grant) => <TimeCell iso={grant.grantedAt} />,
	},
	{
		id: "revoked",
		header: "Revoked at",
		kind: "datetime",
		priority: 3,
		cell: (grant) => <TimeCell iso={grant.revokedAt} />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		hiddenByDefault: true,
		cell: (grant) => <TimeCell iso={grant.createdAt} />,
	},
	{ ...idColumn((grant) => grant.id), hiddenByDefault: true },
];

export const BenefitGrantsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => benefitGrantQueryFromSearch(search), [search]);
	const list = useBenefitGrantList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<BenefitGrantsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns(
		"benefit-grants",
		search.columns,
		(columns) => setSearch({ columns }),
	);

	const customerLabel = useCustomerLabel(search.customer);
	const benefitDetail = useBenefit(
		client,
		search.benefit ?? "",
		search.benefit !== undefined,
	);
	const benefitLabel =
		search.benefit === undefined
			? null
			: (benefitDetail.data?.benefit.name ?? shortId(search.benefit));

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "benefit_grants",
		hasRows: list.error === null && rows.length > 0,
	});

	const statusCounts = useFacetCounts(client, "benefit_grants", "status");
	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: facetValueText(
				search.status.map((status) => BENEFIT_GRANT_STATUS_LABELS[status]),
			),
		});
	}
	if (search.fulfillment !== undefined) {
		filters.push({
			kind: "value",
			label: "delivery",
			value: facetValueText(
				search.fulfillment.map((status) => BENEFIT_DELIVERY_LABELS[status]),
			),
		});
	}
	if (benefitLabel !== null) {
		filters.push({ kind: "value", label: "benefit", value: benefitLabel });
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("grants", filters);
	const total = listTotal(
		useListTotal(client, "benefit_grants", filtered === null),
		filters.length,
		[
			{ counts: statusCounts, selected: search.status },
			{ counts: undefined, selected: search.fulfillment },
		],
	);

	const clearFilters = (): void => {
		setSearch({
			status: undefined,
			fulfillment: undefined,
			benefit: undefined,
			customer: undefined,
			...firstPage,
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<BenefitsTabs view="grants" />
				</div>
			</div>

			<DataTableToolbar
				filters={
					<>
						<FacetFilter
							title="Status"
							options={STATUS_OPTIONS}
							counts={statusCounts}
							selected={search.status ?? []}
							onChange={(values) => {
								const parsed = benefitGrantStatusSchema
									.array()
									.safeParse(values);
								setSearch({
									status:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<FacetFilter
							title="Delivery"
							options={DELIVERY_OPTIONS}
							selected={search.fulfillment ?? []}
							onChange={(values) => {
								const parsed = benefitFulfillmentStatusSchema
									.array()
									.safeParse(values);
								setSearch({
									fulfillment:
										parsed.success && parsed.data.length > 0
											? parsed.data
											: undefined,
									...firstPage,
								});
							}}
						/>
						<div className="domain-list__group">
							<BenefitPicker
								name="benefit"
								label="Filter by benefit"
								placeholder="Filter by benefit"
								className="invoice-customer-filter"
								value={search.benefit ?? null}
								invalid={false}
								disabled={false}
								includeDeleted
								onValueChange={(benefit) =>
									setSearch({ benefit: benefit ?? undefined, ...firstPage })
								}
							/>
							{search.benefit === undefined ? null : (
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label="Clear benefit filter"
									onClick={() =>
										setSearch({ benefit: undefined, ...firstPage })
									}
								>
									<X aria-hidden="true" />
								</Button>
							)}
						</div>
						<div className="domain-list__group">
							<CustomerSelect
								name="customer"
								label="Filter by customer"
								placeholder="Filter by customer"
								className="invoice-customer-filter"
								value={search.customer ?? null}
								invalid={false}
								disabled={false}
								onValueChange={(customer) =>
									setSearch({ customer: customer ?? undefined, ...firstPage })
								}
							/>
							{search.customer === undefined ? null : (
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label="Clear customer filter"
									onClick={() =>
										setSearch({ customer: undefined, ...firstPage })
									}
								>
									<X aria-hidden="true" />
								</Button>
							)}
						</div>
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh benefit grants"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={GRANT_COLUMNS}
							value={shownColumns.value}
							onChange={shownColumns.onChange}
						/>
					</>
				}
			/>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Grants"
						columns={GRANT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(grant) => ({
							open: (
								<Link
									to="/benefit-grants/$id"
									params={{ id: grant.id }}
									state={{ from: "list" }}
								/>
							),
							table: "benefit_grants",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<Ticket />}
									title="No grants yet"
									body="Grants appear here when a customer buys a product that includes a benefit."
								/>
							) : (
								<DomainEmpty
									title={filtered.title}
									body={filtered.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filtered.action}
										</Button>
									}
								/>
							)
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						total={total}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
