import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement, ReactNode } from "react";

import { formatDate, orDash } from "../../lib/domain-format";
import { useWebhookEndpointList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { WebhookQueue } from "./queue";
import { hostOf, PAGE_SIZES, webhookEndpointQueryFromSearch } from "./search";
import type { WebhooksSearch } from "./search";

const route = getRouteApi("/webhooks/");

const SKELETON_ROWS = 8;
const COUNT = new Intl.NumberFormat();

/**
 * The columns are the endpoint's own fields in the order a reader scans them:
 * where events go, what it is for, which events it wants, whether it is live,
 * and when it was added. The summary carries the subscription's shape, not a
 * count — the enabled-events list itself is one click away on the detail.
 */
const HEADERS = ["Endpoint", "Description", "Events", "Active", "Created"];

/** The active filter's three states; a Select needs non-empty values. */
const ALL = "__all";
const ACTIVE = "active";
const INACTIVE = "inactive";

/**
 * The filter's labels, so the trigger names both the field and the choice —
 * "Active endpoints", not a bare "Active" — as a toolbar filter with no
 * visible label must (§7).
 */
const FILTER_LABELS = {
	[ALL]: "All endpoints",
	[ACTIVE]: "Active endpoints",
	[INACTIVE]: "Inactive endpoints",
};

const EndpointsView = ({ head }: { head: ReactNode }): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => webhookEndpointQueryFromSearch(search), [search]);
	const list = useWebhookEndpointList(client, query);

	const setSearch = (patch: Partial<WebhooksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// A changed filter re-cuts the result set, so the cursor and its trail no
	// longer describe anything — reset the pager alongside the filter.
	const resetPager = {
		starting_after: undefined,
		ending_before: undefined,
		trail: [] as string[],
	};

	const rows = list.data?.data ?? [];
	const canOlder = list.data?.hasMore ?? false;
	const canNewer = search.ending_before !== undefined;
	const last = rows[rows.length - 1];

	const page = search.trail.length + (canNewer ? 1 : 0);
	const from = page * search.limit + 1;
	const to = page * search.limit + rows.length;

	const filterValue =
		search.active === undefined ? ALL : search.active ? ACTIVE : INACTIVE;

	const openEndpoint = (id: string): void => {
		void navigate({ to: "/webhooks/$id", params: { id } });
	};

	const filtered = search.active !== undefined;

	return (
		<>
			<div className="domain-list__head">
				{head}
				<div className="domain-list__tools">
					<Select
						items={FILTER_LABELS}
						value={filterValue}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								active:
									value === ACTIVE
										? true
										: value === INACTIVE
											? false
											: undefined,
								...resetPager,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter endpoints by status"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{FILTER_LABELS[ALL]}</SelectItem>
							<SelectItem value={ACTIVE}>{FILTER_LABELS[ACTIVE]}</SelectItem>
							<SelectItem value={INACTIVE}>
								{FILTER_LABELS[INACTIVE]}
							</SelectItem>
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

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				/>
			) : (
				<>
					<div className="domain-rows" data-busy={list.isFetching}>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead key={header}>{header}</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header}>
													<Skeleton className="domain-line" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">
													{filtered
														? "No webhook endpoints match this filter"
														: "No webhook endpoints yet"}
												</p>
												<p className="domain-empty__body">
													{filtered
														? `Filtered by ${FILTER_LABELS[filterValue].toLowerCase()}.`
														: "Endpoints appear here as your app registers them."}
												</p>
												{filtered ? (
													<Button
														variant="outline"
														size="sm"
														onClick={() =>
															setSearch({ active: undefined, ...resetPager })
														}
													>
														Clear filters
													</Button>
												) : null}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((endpoint) => (
										<TableRow
											key={endpoint.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the endpoint for the pointer; the
											// host is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openEndpoint(endpoint.id);
											}}
										>
											<TableCell
												className="domain-rows__id"
												title={endpoint.url}
												translate="no"
											>
												<Link
													to="/webhooks/$id"
													params={{ id: endpoint.id }}
													className="domain-rows__link"
												>
													{hostOf(endpoint.url)}
												</Link>
											</TableCell>
											<TableCell
												className="domain-cell--muted"
												title={endpoint.description ?? undefined}
											>
												{orDash(endpoint.description)}
											</TableCell>
											<TableCell>
												<Badge variant="secondary">{endpoint.eventShape}</Badge>
											</TableCell>
											<TableCell>
												<Badge
													variant="secondary"
													className="domain-status"
													data-tone={endpoint.isActive ? "positive" : "neutral"}
												>
													{endpoint.isActive ? "Active" : "Inactive"}
												</Badge>
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={endpoint.createdAt}
											>
												{formatDate(endpoint.createdAt)}
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">
							{rows.length === 0
								? null
								: `Showing ${COUNT.format(from)}–${COUNT.format(to)}`}
						</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: unknown) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...resetPager,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Endpoints per page"
								>
									<SelectValue>
										{(selected: unknown) => `${String(selected)} per page`}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{PAGE_SIZES.map((size) => (
										<SelectItem key={size} value={String(size)}>
											{size} per page
										</SelectItem>
									))}
								</SelectContent>
							</Select>

							<Button
								variant="outline"
								size="icon"
								aria-label="Previous page"
								disabled={!canNewer}
								focusableWhenDisabled
								onClick={() =>
									setSearch({
										ending_before: search.trail[search.trail.length - 1],
										trail: search.trail.slice(0, -1),
										starting_after: undefined,
									})
								}
							>
								<ChevronLeft size={14} aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={!canOlder || last === undefined}
								focusableWhenDisabled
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
						</div>
					</div>
				</>
			)}
		</>
	);
};

/** The two segments of the webhooks page, in the order they are offered. */
const TABS = [
	{ view: "endpoints", label: "Endpoints" },
	{ view: "queue", label: "Queue" },
] as const;

/**
 * The webhooks page is two views under one `?view=` tab: the endpoints table
 * a reader manages, and the live delivery queue across every endpoint. The
 * tab writes with `replace` so switching views is not a back-button stop.
 * The title and tabs are handed to the active view, which lays them out in
 * one header row with its own tools — the header every list page shares.
 */
export const WebhooksListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();

	const head = (
		<>
			<h1 className="domain-list__title">Webhooks</h1>
			<Tabs
				value={search.view}
				onValueChange={(view: WebhooksSearch["view"]) => {
					void navigate({
						search: (prev) => ({ ...prev, view }),
						replace: true,
					});
				}}
			>
				<TabsList aria-label="Webhooks views">
					{TABS.map((tab) => (
						<TabsTrigger key={tab.view} value={tab.view}>
							{tab.label}
						</TabsTrigger>
					))}
				</TabsList>
			</Tabs>
		</>
	);

	return (
		<div className="domain-list">
			{search.view === "queue" ? (
				<WebhookQueue active head={head} />
			) : (
				<EndpointsView head={head} />
			)}
		</div>
	);
};
