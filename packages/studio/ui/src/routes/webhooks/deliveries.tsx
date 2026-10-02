import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { useDebouncer, useThrottler } from "@tanstack/react-pacer";
import { getRouteApi } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	DOMAIN_LIST_LIMIT_MAX,
	deliveryStatusSchema,
} from "../../../../src/lanes/domain/contract";
import { deliveryColumns } from "../../components/delivery-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import {
	ALL_STATUSES_LABEL,
	DELIVERY_STATUS_LABELS,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useDeliveryList,
	useEventTail,
	useWebhookEndpointList,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { useListHotkeys } from "../use-list-hotkeys";
import { deliveriesQueryFromSearch, hostOf } from "./search";
import type { WebhooksSearch } from "./search";

const route = getRouteApi("/webhooks/");

/** Throttled and debounced, as the old queue did: a burst refreshes at this pace. */
const TAIL_REFRESH_MS = 800;
const ALL_EVENTS = {} as const;
const ALL = "all";
const COLUMNS = deliveryColumns("all");

/**
 * Every endpoint's deliveries, paged like every list. "Last 24 hours" is a
 * filter, not the only window. On the newest page, runtime frames refetch the
 * list while live; an older page is a fixed slice, so it never moves.
 */
export const WebhookDeliveries = ({
	head,
}: {
	head: ReactNode;
}): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const setSearch = (patch: Partial<WebhooksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	// Read each render so a live refetch moves the 24h window, at most once a minute.
	const minute = Math.floor(Date.now() / 60_000);
	const query = useMemo(
		() => deliveriesQueryFromSearch(search, new Date(minute * 60_000)),
		[search, minute],
	);
	const list = useDeliveryList(client, query);
	const endpoints = useWebhookEndpointList(client, {
		limit: DOMAIN_LIST_LIMIT_MAX,
	});

	const newest =
		search.starting_after === undefined && search.ending_before === undefined;
	const [paused, setPaused] = useState(false);
	const live = newest && !paused;
	const tail = useEventTail(ALL_EVENTS, live);
	const latestFrame = tail.events[tail.events.length - 1];
	const refetch = (): void => {
		void list.refetch();
	};
	const whileBusy = useThrottler(refetch, { wait: TAIL_REFRESH_MS });
	const onceSettled = useDebouncer(refetch, { wait: TAIL_REFRESH_MS });
	useEffect(() => {
		if (!live) {
			whileBusy.cancel();
			onceSettled.cancel();
			return;
		}
		if (latestFrame === undefined) return;
		whileBusy.maybeExecute();
		onceSettled.maybeExecute();
	}, [latestFrame, live, whileBusy, onceSettled]);

	const endpointHost = (id: string): string => {
		const endpoint = endpoints.data?.data.find((row) => row.id === id);
		return endpoint === undefined ? id : hostOf(endpoint.url);
	};
	const filters: ListFilter[] = [
		...(search.status === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "status",
						value: DELIVERY_STATUS_LABELS[search.status],
					},
				]),
		...(search.endpoint === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "endpoint",
						value: endpointHost(search.endpoint),
					},
				]),
		...(search.window === undefined
			? []
			: [{ kind: "value" as const, label: "time", value: "last 24 hours" }]),
	];
	const filtered = emptyFilterCopy("deliveries", filters);
	const clearFilters = (): void =>
		setSearch({
			status: undefined,
			endpoint: undefined,
			window: undefined,
			...firstPage,
		});
	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({
		resource: "deliveries",
		hasRows: list.error === null && rows.length > 0,
	});

	return (
		<>
			<div className="domain-list__head">
				{head}
				<div className="domain-list__tools">
					<Select
						value={search.status ?? ALL}
						onValueChange={(value: unknown) => {
							const status = deliveryStatusSchema.safeParse(value);
							setSearch({
								status: status.success ? status.data : undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label={STATUS_FILTER_LABEL}
						>
							<SelectValue>
								{(value: unknown) => {
									const status = deliveryStatusSchema.safeParse(value);
									return status.success
										? DELIVERY_STATUS_LABELS[status.data]
										: ALL_STATUSES_LABEL;
								}}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{ALL_STATUSES_LABEL}</SelectItem>
							{deliveryStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{DELIVERY_STATUS_LABELS[status]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={search.endpoint ?? ALL}
						onValueChange={(value: unknown) =>
							setSearch({
								endpoint: value === ALL ? undefined : String(value),
								...firstPage,
							})
						}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by endpoint"
						>
							<SelectValue>
								{(value: unknown) =>
									value === ALL ? "All endpoints" : endpointHost(String(value))
								}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>All endpoints</SelectItem>
							{(endpoints.data?.data ?? []).map((endpoint) => (
								<SelectItem key={endpoint.id} value={endpoint.id}>
									{hostOf(endpoint.url)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={search.window ?? "any"}
						onValueChange={(value: unknown) =>
							setSearch({
								window: value === "24h" ? "24h" : undefined,
								...firstPage,
							})
						}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by time"
						>
							<SelectValue>
								{(value: unknown) =>
									value === "24h" ? "Last 24 hours" : "Any time"
								}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="any">Any time</SelectItem>
							<SelectItem value="24h">Last 24 hours</SelectItem>
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<LiveControl
							live={live}
							state={tail.state}
							subject="deliveries"
							onToggle={() => {
								// Live only follows the newest page; watching from an older one jumps there.
								if (!newest) {
									setPaused(false);
									setSearch({ ...firstPage });
									return;
								}
								setPaused((on) => !on);
							}}
						/>
						<Button
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={refetch}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>
			</div>
			{list.error !== null ? (
				<DomainErrorPanel error={list.error} onRetry={refetch}>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Deliveries"
						columns={COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No deliveries yet"
									body="Deliveries appear here as your app emits events to an endpoint."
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
						noun="Deliveries"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</>
	);
};
