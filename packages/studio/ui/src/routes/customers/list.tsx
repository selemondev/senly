import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactElement } from "react";

import type { CellValue } from "../../../../src/lanes/database/contract";
import { DataGrid } from "../../components/data-grid";
import type { DataGridColumn } from "../../components/data-grid";
import { useCustomerList } from "../../lib/queries";
import { useDomainClient } from "./client";

import "./domain.css";
import { DomainErrorPanel } from "./errors";
import { customerLabel } from "./format";
import { customerQueryFromSearch, PAGE_SIZES } from "./search";
import type { CustomersSearch } from "./search";

const route = getRouteApi("/customers/");

/** Rows a skeleton stands in for, so the grid area keeps its height. */
const SKELETON_ROWS = 12;

/** Which field the single filter box writes to; both round-trip in the URL. */
type FilterField = "email" | "phone";

/**
 * The list is a projection of `CustomerSummary`, not of a table: the columns
 * are fixed, so they are declared once instead of derived from a snapshot.
 * `dataType` is what the frozen cell renderer reads to pick its alignment
 * and its timestamp formatting, so the names match the physical types the
 * explorer shows for the same values.
 */
const COLUMNS: DataGridColumn[] = [
	{
		id: "id",
		header: "id",
		dataType: "text",
		isPrimaryKey: true,
		nullable: false,
		foreignKey: null,
	},
	{
		id: "email",
		header: "email",
		dataType: "text",
		isPrimaryKey: false,
		nullable: true,
		foreignKey: null,
	},
	{
		id: "name",
		header: "name",
		dataType: "text",
		isPrimaryKey: false,
		nullable: true,
		foreignKey: null,
	},
	{
		id: "phone",
		header: "phone",
		dataType: "text",
		isPrimaryKey: false,
		nullable: true,
		foreignKey: null,
	},
	{
		id: "external_id",
		header: "external id",
		dataType: "text",
		isPrimaryKey: false,
		nullable: true,
		foreignKey: null,
	},
	{
		id: "created",
		header: "created",
		dataType: "timestamptz",
		isPrimaryKey: false,
		nullable: false,
		foreignKey: null,
	},
];

export const CustomersListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => customerQueryFromSearch(search), [search]);
	const list = useCustomerList(client, query);

	const [field, setField] = useState<FilterField>(
		search.phone !== undefined && search.email === undefined
			? "phone"
			: "email",
	);
	const committed = (field === "email" ? search.email : search.phone) ?? "";
	const [draft, setDraft] = useState(committed);
	// Back/forward and the clear button change the filter without going
	// through the box, so the box follows the URL rather than owning it.
	useEffect(() => {
		setDraft(committed);
	}, [committed]);

	const setSearch = (patch: Partial<CustomersSearch>): void => {
		// `replace` keeps the URL shareable without turning every page step
		// into a history entry the back button has to walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	/** Any filter change lands on the first page: a cursor from the previous
	 * result set names a row this one may not contain, and the trail behind
	 * it describes pages of a different result set. */
	const applyFilter = (next: FilterField, value: string): void => {
		setSearch({
			email: next === "email" && value !== "" ? value : undefined,
			phone: next === "phone" && value !== "" ? value : undefined,
			starting_after: undefined,
			ending_before: undefined,
			trail: [],
		});
	};

	const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		applyFilter(field, draft.trim());
	};

	const rows = list.data?.data ?? [];
	// `hasMore` is the lane's over-fetch verdict in the direction it paged,
	// which is always "older" for the pager: the cursor it produces is
	// `ending_before`. The way back is the trail, not a verdict.
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;

	const last = rows[rows.length - 1];

	const gridRows: CellValue[][] = rows.map((customer) => [
		customer.id,
		customer.email,
		customerLabel(customer),
		customer.phoneNumber,
		customer.externalId,
		customer.createdAt,
	]);

	const openRow = (index: number): void => {
		const customer = rows[index];
		if (customer === undefined) return;
		void navigate({ to: "/customers/$id", params: { id: customer.id } });
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Customers</h1>
				<p className="domain-list__hint">
					Enter or double-click a row to open it.
				</p>
			</div>

			<div className="domain-toolbar">
				<form className="domain-toolbar__filter" onSubmit={onSubmit}>
					<Select
						value={field}
						onValueChange={(next: unknown) => {
							const chosen: FilterField = next === "phone" ? "phone" : "email";
							setField(chosen);
							// Moving the box to the other field retires the filter it
							// was holding: two live filters the box cannot both show
							// would make the URL and the screen disagree.
							applyFilter(chosen, draft.trim());
						}}
					>
						<SelectTrigger
							className="domain-toolbar__field"
							aria-label="Filter field"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="email">Email</SelectItem>
							<SelectItem value="phone">Phone</SelectItem>
						</SelectContent>
					</Select>
					<Input
						className="domain-toolbar__input"
						value={draft}
						placeholder={field === "email" ? "name@example.com" : "+15550100"}
						aria-label={`Filter customers by ${field}`}
						onChange={(event) => setDraft(event.target.value)}
						onBlur={() => {
							if (draft.trim() !== committed) applyFilter(field, draft.trim());
						}}
					/>
					{committed === "" ? null : (
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="domain-toolbar__action"
							aria-label="Clear filter"
							onClick={() => applyFilter(field, "")}
						>
							<X size={14} aria-hidden="true" />
						</Button>
					)}
				</form>

				<span className="domain-toolbar__spacer" />

				<span className="domain-toolbar__range">
					{`page ${search.trail.length + 1}`}
					{rows.length === 0 ? "" : ` · ${rows.length} rows`}
				</span>

				<Select
					value={String(search.limit)}
					onValueChange={(next: unknown) => {
						const size = Number(next);
						// A different page size re-cuts the pages, so the trail of
						// cursors behind this one no longer describes anything.
						setSearch({
							limit: Number.isFinite(size) ? size : undefined,
							starting_after: undefined,
							ending_before: undefined,
							trail: [],
						});
					}}
				>
					<SelectTrigger
						className="domain-toolbar__field"
						aria-label="Rows per page"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{PAGE_SIZES.map((size) => (
							<SelectItem key={size} value={String(size)}>
								{size}
							</SelectItem>
						))}
					</SelectContent>
				</Select>

				<Button
					variant="ghost"
					size="icon"
					className="domain-toolbar__action"
					aria-label="Previous page"
					disabled={!canNewer}
					onClick={() =>
						setSearch({
							// Pop the hop that led here: the last trail entry is the
							// cursor of the page before this one, and an empty trail
							// means that page was the first one.
							ending_before: search.trail[search.trail.length - 1],
							trail: search.trail.slice(0, -1),
							starting_after: undefined,
						})
					}
				>
					<ChevronLeft size={14} aria-hidden="true" />
				</Button>
				<Button
					variant="ghost"
					size="icon"
					className="domain-toolbar__action"
					aria-label="Next page"
					disabled={!canOlder || last === undefined}
					onClick={() =>
						setSearch({
							ending_before: last?.id,
							trail:
								search.ending_before === undefined
									? []
									: [...search.trail, search.ending_before],
							starting_after: undefined,
						})
					}
				>
					<ChevronRight size={14} aria-hidden="true" />
				</Button>
				<Button
					variant="ghost"
					size="icon"
					className="domain-toolbar__action"
					aria-label="Refresh"
					data-busy={list.isFetching}
					onClick={() => {
						void list.refetch();
					}}
				>
					<RefreshCw size={14} aria-hidden="true" />
				</Button>
			</div>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{committed === "" ? null : (
						<div className="domain-error__actions">
							<Button
								variant="outline"
								size="sm"
								onClick={() => applyFilter(field, "")}
							>
								Clear filter
							</Button>
						</div>
					)}
				</DomainErrorPanel>
			) : list.isPending ? (
				<div className="domain-list__skeleton" aria-busy="true">
					{Array.from({ length: SKELETON_ROWS }, (_, row) => (
						<Skeleton key={row} className="domain-list__skeleton-row" />
					))}
				</div>
			) : (
				<DataGrid
					columns={COLUMNS}
					rows={gridRows}
					// Cursor paging has no absolute offset to number rows from, so
					// the gutter counts within the page rather than lying about a
					// position in a set nobody counted.
					rowOffset={0}
					sort={null}
					onSortChange={() => {
						// The lane pages by id; there is no sortable projection yet.
					}}
					onRowActivate={openRow}
					isFetching={list.isFetching}
					emptyMessage={
						committed === ""
							? "This instance has no customers yet."
							: "No customers match this filter."
					}
				/>
			)}
		</div>
	);
};
