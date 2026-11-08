import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import type {
	DiscountState,
	DiscountSummary,
} from "../../../../src/lanes/domain/contract";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { useDiscountList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { CheckoutTabs } from "../checkout-sessions/tabs";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { discountValueLabel } from "../discounts/write-form";
import { useListHotkeys } from "../use-list-hotkeys";
import { promotionCodeQueryFromSearch } from "./search";
import type { PromotionCodesSearch } from "./search";

import "../domain.css";

const route = getRouteApi("/promotion-codes");

const COUNT = new Intl.NumberFormat();

const CODE_MAX_LENGTH = 50;

const PROMOTION_CODE_STATES: Record<
	DiscountState,
	{ label: string; tone: StatusTone }
> = {
	valid: { label: "Active", tone: "positive" },
	scheduled: { label: "Scheduled", tone: "info" },
	expired: { label: "Expired", tone: "neutral" },
	used_up: { label: "Used up", tone: "neutral" },
	inactive: { label: "Inactive", tone: "neutral" },
};

const PROMOTION_CODE_COLUMNS: ReadonlyArray<DomainColumn<DiscountSummary>> = [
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
				<StatusBadge tone={PROMOTION_CODE_STATES[discount.state].tone}>
					{PROMOTION_CODE_STATES[discount.state].label}
				</StatusBadge>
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
		id: "value",
		header: "Value",
		kind: "money",
		priority: 2,
		cell: (discount) => discountValueLabel(discount),
	},
	{
		id: "redeemed",
		header: "Redeemed",
		kind: "count",
		priority: 2,
		cell: (discount) =>
			`${COUNT.format(discount.timesRedeemed)} / ${
				discount.maxUses === null ? "No limit" : COUNT.format(discount.maxUses)
			}`,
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
];

export const PromotionCodesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const query = useMemo(() => promotionCodeQueryFromSearch(search), [search]);
	const list = useDiscountList(client, query);
	const { refresh, refreshing } = useRefresh(list.refetch);

	const setSearch = (patch: Partial<PromotionCodesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const box = useSearchTerm(search.code, (term) =>
		setSearch({ code: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);
	const committed = search.code.trim();

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "promotion_codes",
		search: { ref: searchInput, label: "Search promotion codes" },
		hasRows: list.error === null && rows.length > 0,
	});

	const filters: ListFilter[] =
		committed === "" ? [] : [{ kind: "term", label: "code", value: committed }];
	const filtered = emptyFilterCopy("promotion codes", filters);
	const clearFilters = (): void => {
		box.clear();
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<CheckoutTabs view="codes" />
				</div>

				<div className="domain-list__tools">
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search by exact code"
							aria-label="Search promotion codes by exact code"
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
					<div className="domain-list__group">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Refresh promotion codes"
							pending={refreshing}
							onClick={refresh}
						>
							<RefreshCw aria-hidden="true" />
						</Button>
					</div>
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
						label="Promotion codes"
						columns={PROMOTION_CODE_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No promotion codes yet"
									body="Discount codes appear here once the app or Studio creates a discount."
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
						noun="Promotion codes"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
