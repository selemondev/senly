import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, X } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import {
	benefitFulfillmentStatusSchema,
	benefitGrantStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { BenefitGrantSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { EmptyCell, LinkedRecordCell, TextCell } from "../../components/cells";
import { ColumnsMenu } from "../../components/columns-menu";
import { CustomerCell, useCustomerLabel } from "../../components/customer-cell";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { shortId } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useBenefit, useBenefitGrantList } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { BenefitPicker } from "../benefits/benefit-picker";
import {
	BENEFIT_DELIVERY_LABELS,
	BENEFIT_GRANT_STATUS_LABELS,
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

const ALL = "__all";

const ALL_DELIVERIES_LABEL = "All deliveries";

const STATUS_ITEMS: Record<string, string> = {
	[ALL]: ALL_STATUSES_LABEL,
	...BENEFIT_GRANT_STATUS_LABELS,
};

const DELIVERY_ITEMS: Record<string, string> = {
	[ALL]: ALL_DELIVERIES_LABEL,
	...BENEFIT_DELIVERY_LABELS,
};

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
		cell: (grant) => (
			<StatusCell>
				<BenefitGrantStatusBadge status={grant.status} />
			</StatusCell>
		),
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
				<StatusCell>
					<BenefitDeliveryBadge status={grant.fulfillmentStatus} />
				</StatusCell>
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

	const filters: ListFilter[] = [];
	if (search.status !== undefined) {
		filters.push({
			kind: "value",
			label: "status",
			value: BENEFIT_GRANT_STATUS_LABELS[search.status],
		});
	}
	if (search.fulfillment !== undefined) {
		filters.push({
			kind: "value",
			label: "delivery",
			value: BENEFIT_DELIVERY_LABELS[search.fulfillment],
		});
	}
	if (benefitLabel !== null) {
		filters.push({ kind: "value", label: "benefit", value: benefitLabel });
	}
	if (customerLabel !== null) {
		filters.push({ kind: "value", label: "customer", value: customerLabel });
	}
	const filtered = emptyFilterCopy("grants", filters);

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

				<div className="domain-list__tools benefit-grants__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? ALL}
						onValueChange={(next: unknown) => {
							const parsed = benefitGrantStatusSchema.safeParse(next);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label={STATUS_FILTER_LABEL}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{ALL_STATUSES_LABEL}</SelectItem>
							{benefitGrantStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{BENEFIT_GRANT_STATUS_LABELS[status]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						items={DELIVERY_ITEMS}
						value={search.fulfillment ?? ALL}
						onValueChange={(next: unknown) => {
							const parsed = benefitFulfillmentStatusSchema.safeParse(next);
							setSearch({
								fulfillment: parsed.success ? parsed.data : undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by delivery"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{ALL_DELIVERIES_LABEL}</SelectItem>
							{benefitFulfillmentStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{BENEFIT_DELIVERY_LABELS[status]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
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
								onClick={() => setSearch({ benefit: undefined, ...firstPage })}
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
								onClick={() => setSearch({ customer: undefined, ...firstPage })}
							>
								<X aria-hidden="true" />
							</Button>
						)}
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh benefit grants"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
					<ColumnsMenu
						columns={GRANT_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				</div>
			</div>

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
						visibleColumns={search.columns}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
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
						noun="Grants"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
