import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { DiscountSummary } from "../../../../src/lanes/domain/contract";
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
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDiscountList, useDomainOverview } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { DiscountStateBadge, redemptionsLabel } from "./detail";
import { discountQueryFromSearch } from "./search";
import type { DiscountActiveFilter, DiscountsSearch } from "./search";
import { DiscountCreateSheet } from "./write";
import { discountValueLabel, durationLabel } from "./write-form";

const route = getRouteApi("/discounts/");

const COUNT = new Intl.NumberFormat();

const DISCOUNT_COLUMNS: ReadonlyArray<DomainColumn<DiscountSummary>> = [
	idColumn((discount) => discount.id),
	{
		id: "code",
		header: "Code",
		kind: "id",
		priority: 1,
		cell: (discount) => (
			<Link
				to="/discounts/$id"
				params={{ id: discount.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{discount.code}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (discount) => (
			<StatusCell>
				<DiscountStateBadge state={discount.state} />
			</StatusCell>
		),
	},
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 3,
		title: (discount) => discount.name ?? undefined,
		cell: (discount) =>
			discount.name === null || discount.name === "" ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<span className="domain-cell__clip">{discount.name}</span>
			),
	},
	{
		id: "duration",
		header: "Duration",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (discount) => durationLabel(discount),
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
		id: "value",
		header: "Value",
		kind: "money",
		priority: 2,
		cell: (discount) => discountValueLabel(discount),
	},
	{
		id: "redemptions",
		header: "Redemptions",
		kind: "count",
		priority: 2,
		cell: (discount) => redemptionsLabel(discount),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (discount) => <TimeCell iso={discount.createdAt} />,
	},
];

const ACTIVE_ITEMS: Record<DiscountActiveFilter, string> = {
	all: ALL_STATUSES_LABEL,
	active: "Active",
	inactive: "Inactive",
};

/** The SDK's cap on a code; a longer term is an invalid query. */
const CODE_MAX_LENGTH = 50;

export const DiscountsListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [creating, setCreating] = useState(false);

	const query = useMemo(() => discountQueryFromSearch(search), [search]);
	const list = useDiscountList(client, query);
	// The overview already caches the total, so the cursor-paged list never counts the table.
	const overview = useDomainOverview(client);
	const total = overview.data?.counters.discounts;

	const setSearch = (patch: Partial<DiscountsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Untrimmed, so typing a space between words survives; a new code resets the cursor to page one.
	const box = useSearchTerm(search.code, (term) =>
		setSearch({ code: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The box runs ahead of the fetch, so the empty state names the code the lane answered.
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

	const filters: ListFilter[] = [];
	if (search.active !== "all") {
		filters.push({
			kind: "value",
			label: "status",
			value: ACTIVE_ITEMS[search.active],
		});
	}
	if (committed !== "") {
		filters.push({ kind: "term", label: "code", value: committed });
	}
	const filtered = emptyFilterCopy("discounts", filters);

	const clearFilters = (): void => {
		box.clear();
		setSearch({ active: "all", ...firstPage });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Discounts</h1>
					{total === undefined ? null : (
						<Badge variant="secondary">{COUNT.format(total)}</Badge>
					)}
				</div>

				<div className="domain-list__tools">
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
										// The button leaves with the term, so focus returns to the box.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					<div className="domain-list__group">
						<Select
							items={ACTIVE_ITEMS}
							value={search.active}
							onValueChange={(next: unknown) => {
								const value = String(next);
								setSearch({
									active:
										value === "active" || value === "inactive" ? value : "all",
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
								<SelectItem value="all">{ALL_STATUSES_LABEL}</SelectItem>
								<SelectItem value="active">Active</SelectItem>
								<SelectItem value="inactive">Inactive</SelectItem>
							</SelectContent>
						</Select>
						<Button
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={() => {
								void list.refetch();
							}}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						focusableWhenDisabled
						// Disabled, not hidden, so the reason reaches screen readers instead of a tooltip.
						aria-label={
							handshake.readOnly
								? disabledActionLabel("Create discount", READ_ONLY_REASON)
								: "Create discount"
						}
						onClick={() => setCreating(true)}
					>
						<Plus size={14} aria-hidden="true" data-icon="inline-start" />
						Create discount
					</Button>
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
						label="Discounts"
						columns={DISCOUNT_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No discounts yet"
									body="Discounts appear here once the app or Studio creates them."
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
						noun="Discounts"
						// The overview total covers every discount, not a filtered page.
						total={filtered === null ? total : undefined}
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
