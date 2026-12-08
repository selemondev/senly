import { Button } from "@senly/ui/react/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { BadgePercent, Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { DiscountListRow } from "../../../../src/lanes/domain/contract";
import { IdCell, TextCell } from "../../components/cells";
import { ListCountBadge } from "../../components/count-badge";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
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
import {
	DomainPager,
	listTotal,
	pagerTotal,
} from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDiscountList, useDomainOverview } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { ActiveFacet } from "../active-facet";

import "../domain.css";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import {
	appliesToText,
	DiscountStatusCell,
	redemptionsText,
	termsText,
} from "./list-cells";
import { discountQueryFromSearch } from "./search";
import type { DiscountsSearch } from "./search";
import { DiscountCreateSheet } from "./write";

const route = getRouteApi("/discounts/");

const DISCOUNT_COLUMNS: ReadonlyArray<DomainColumn<DiscountListRow>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		required: true,
		className: "domain-rows__name",
		title: (discount) => discount.name ?? discount.code,
		cell: (discount) => (
			<Link
				to="/discounts/$id"
				params={{ id: discount.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{discount.name === null || discount.name === "" ? (
					<span translate="no">{discount.code}</span>
				) : (
					discount.name
				)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (discount) => <DiscountStatusCell discount={discount} />,
	},
	{
		id: "terms",
		header: "Terms",
		kind: "text",
		priority: 1,
		cell: (discount) => termsText(discount),
	},
	{
		id: "code",
		header: "Code",
		kind: "id",
		priority: 2,
		cell: (discount) => (
			<IdCell value={discount.code} subject="code" shorten={(code) => code} />
		),
	},
	{
		id: "appliesTo",
		header: "Applies to",
		kind: "text",
		priority: 2,
		cell: (discount) => <TextCell value={appliesToText(discount)} clip />,
	},
	{
		id: "redemptions",
		header: "Redemptions",
		kind: "count",
		priority: 2,
		title: (discount) =>
			discount.maxUses === null ? "No redemption limit" : undefined,
		cell: (discount) => redemptionsText(discount),
	},
	{
		id: "starts",
		header: "Starts",
		kind: "date",
		priority: 3,
		cell: (discount) => <TimeCell iso={discount.startsAt} format="date" />,
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		cell: (discount) => <TimeCell iso={discount.expiresAt} format="date" />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		sortable: true,
		cell: (discount) => <TimeCell iso={discount.createdAt} />,
	},
	idColumn((discount) => discount.id),
];

const CODE_MAX_LENGTH = 50;

export const DiscountsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => discountQueryFromSearch(search), [search]);
	const list = useDiscountList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.discounts;

	const setSearch = (patch: Partial<DiscountsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const shownColumns = useListColumns("discounts", search.columns, (columns) =>
		setSearch({ columns }),
	);

	const box = useSearchTerm(search.code, (term) =>
		setSearch({ code: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	const committed = search.code.trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "discounts",
		search: { ref: searchInput, label: "Search discounts" },
		hasRows: list.error === null && rows.length > 0,
		create: handshake.readOnly
			? undefined
			: { label: "Create discount", run: () => setCreating(true) },
	});

	const sort: SortState = {
		value: search.order ?? SORT_ORDER_DEFAULT,
		onChange: (order) => setSearch({ order: orderParam(order), ...firstPage }),
	};

	const filters: ListFilter[] = [];
	if (search.active !== "all") {
		filters.push({
			kind: "value",
			label: "status",
			value: search.active === "active" ? "Active" : "Inactive",
		});
	}
	if (committed !== "") {
		filters.push({ kind: "term", label: "code", value: committed });
	}
	const filtered = emptyFilterCopy("discounts", filters);
	const filteredTotal = listTotal(total, filters.length);
	const headerCount =
		filtered === null
			? total
			: list.isPending
				? undefined
				: pagerTotal(pager, filteredTotal);

	const clearFilters = (): void => {
		box.clear();
		setSearch({ active: "all", ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Discounts</h1>
					{overview.error === null ? (
						<ListCountBadge count={headerCount} filtered={filtered !== null} />
					) : null}
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create discount", READ_ONLY_REASON)
								: "Create discount"
						}
						onClick={() => setCreating(true)}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Create discount
					</Button>
				</div>
			</div>

			<DataTableToolbar
				search={
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search by exact code"
							aria-label="Search discounts by exact code"
							autoComplete="off"
							spellCheck={false}
							translate="no"
							maxLength={CODE_MAX_LENGTH}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										box.clear();
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
				}
				filters={
					<ActiveFacet
						value={
							search.active === "all" ? undefined : search.active === "active"
						}
						inactiveLabel="Inactive"
						onChange={(active) =>
							setSearch({
								active:
									active === undefined ? "all" : active ? "active" : "inactive",
								...firstPage,
							})
						}
					/>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh discounts"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
						<SortMenu {...sort} />
						<ViewMenu
							columns={DISCOUNT_COLUMNS}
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
						label="Discounts"
						columns={DISCOUNT_COLUMNS}
						visibleColumns={shownColumns.value}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						sort={sort}
						onColumnsChange={shownColumns.onChange}
						rowActions={(discount) => ({
							open: (
								<Link
									to="/discounts/$id"
									params={{ id: discount.id }}
									state={{ from: "list" }}
								/>
							),
							table: "discounts",
						})}
						empty={
							filtered === null ? (
								<DomainEmpty
									icon={<BadgePercent />}
									title="No discounts yet"
									body="Discounts appear here once the app or Studio creates them."
									action={
										handshake.readOnly ? undefined : (
											<Button
												variant="outline"
												size="sm"
												onClick={() => setCreating(true)}
											>
												<Plus aria-hidden="true" data-icon="inline-start" />
												Create discount
											</Button>
										)
									}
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
						total={filteredTotal}
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
			<DiscountCreateSheet open={creating} onOpenChange={setCreating} />
		</div>
	);
};
