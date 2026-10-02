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
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { orDash } from "../../lib/domain-format";
import {
	ALL_STATUSES_LABEL,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDiscountList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { DiscountStateBadge, discountExpiry, redemptionsLabel } from "./detail";
import { discountQueryFromSearch } from "./search";
import type { DiscountActiveFilter, DiscountsSearch } from "./search";
import { DiscountCreateSheet } from "./write";
import { discountValueLabel, durationLabel } from "./write-form";

const route = getRouteApi("/discounts/");

const DISCOUNT_COLUMNS: ReadonlyArray<DomainColumn<DiscountSummary>> = [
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
		id: "value",
		header: "Value",
		kind: "money",
		priority: 1,
		cell: (discount) => discountValueLabel(discount),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (discount) => <DiscountStateBadge state={discount.state} />,
	},
	{
		id: "redemptions",
		header: "Redemptions",
		kind: "count",
		priority: 2,
		cell: (discount) => redemptionsLabel(discount),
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
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		cell: (discount) => {
			const when = discountExpiry(discount);
			if (when === null)
				return <span className="domain-cell--muted">Never</span>;
			return when.kind === "starts" ? (
				<TimeCell iso={when.at} format="date" prefix="Starts" />
			) : (
				<TimeCell iso={when.at} format="date" />
			);
		},
	},
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 3,
		title: (discount) => discount.name ?? undefined,
		cell: (discount) => (
			<span className="domain-cell__clip">{orDash(discount.name)}</span>
		),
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

	const setSearch = (patch: Partial<DiscountsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// As on the customers list: the URL takes the settled code untrimmed, and
	// a new code lands on the first page.
	const box = useSearchTerm(search.code, (term) =>
		setSearch({ code: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The code the rows on screen were fetched with, which the box runs ahead
	// of while the reader types: the empty state names what the lane answered.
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
				</div>

				<div className="domain-list__tools">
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
										// The button leaves with the term; the reader keeps typing.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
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

				<div className="domain-list__primary">
					<Button
						className="domain-list__new"
						disabled={handshake.readOnly}
						// Disabled, never hidden, with the reason where a screen reader
						// finds it.
						aria-label={
							handshake.readOnly
								? "Create discount — unavailable, this connector is read-only"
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
									body="Discounts appear here as soon as your app or Studio creates them."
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
