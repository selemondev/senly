import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Input } from "@senly/ui/react/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { getRouteApi } from "@tanstack/react-router";
import { ArrowDown, RotateCw } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { LogStreamQueryInput } from "../../../../src/lanes/system/contract";
import { responseCodeTone } from "../../components/delivery-columns";
import { JsonCode } from "../../components/json-code";
import { HttpRoute, StatusBadge } from "../../components/status-badge";
import {
	formatDuration,
	formatStreamTime,
	orDash,
} from "../../lib/domain-format";
import { LOG_ROWS_MAX, useLogStream } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import type { SearchBox } from "../../lib/search-term";

import "../domain.css";
import { LiveControl } from "../live-control";

import "./logs.css";
import {
	activeFilters,
	levelTone,
	LOG_LEVELS,
	logRowFrom,
	logsSearchSchema,
} from "./view";
import type { LogRow, LogsSearch } from "./view";

const route = getRouteApi("/logs");

const ALL = "__all";

const LEVEL_ITEMS = {
	[ALL]: "All levels",
	...Object.fromEntries(LOG_LEVELS.map((level) => [level, level])),
} satisfies Record<string, string>;

const FOLLOW_SLACK = 8;

const actionText = (row: LogRow): string | null =>
	[row.action, row.outcome]
		.filter((part): part is string => part !== null)
		.join(" · ") || null;

const requestText = (row: LogRow): string | null =>
	row.route === null
		? actionText(row)
		: [row.method, row.route]
				.filter((part): part is string => part !== null)
				.join(" ");

const FilterInput = ({
	label,
	box,
}: {
	label: string;
	box: SearchBox;
}): ReactElement => (
	<Input
		className="log-filter"
		value={box.term}
		placeholder={label}
		aria-label={label}
		spellCheck={false}
		autoComplete="off"
		onChange={(event) => box.change(event.target.value)}
		onKeyDown={(event) => {
			if (event.key === "Enter") box.submit();
		}}
	/>
);

export const LogsPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();

	const setSearch = (patch: Partial<LogsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const domainBox = useSearchTerm(search.domain ?? "", (term) =>
		setSearch({ domain: term.trim() === "" ? undefined : term.trim() }),
	);
	const outcomeBox = useSearchTerm(search.outcome ?? "", (term) =>
		setSearch({ outcome: term.trim() === "" ? undefined : term.trim() }),
	);

	const query: LogStreamQueryInput = {
		level: search.level,
		domain: search.domain,
		outcome: search.outcome,
	};

	const { state, rows, retry } = useLogStream(query, search.live);
	const view = useMemo(() => rows.map(logRowFrom), [rows]);

	const scrollRef = useRef<HTMLDivElement>(null);
	const [pinned, setPinned] = useState(true);

	const onScroll = (): void => {
		const el = scrollRef.current;
		if (el === null) return;
		setPinned(el.scrollTop + el.clientHeight >= el.scrollHeight - FOLLOW_SLACK);
	};

	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (el === null || !pinned) return;
		el.scrollTop = el.scrollHeight;
	}, [view, pinned]);

	const jumpToLatest = (): void => {
		const el = scrollRef.current;
		if (el === null) return;
		el.scrollTop = el.scrollHeight;
		setPinned(true);
	};

	const filters = activeFilters(search);
	const clearFilters = (): void => {
		domainBox.clear();
		outcomeBox.clear();
		setSearch({ level: undefined });
	};

	return (
		<div className="domain-list log">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Logs</h1>
				</div>

				<div className="domain-list__tools">
					<LiveControl
						live={search.live}
						state={state}
						subject="logs"
						onToggle={() => setSearch({ live: !search.live })}
					/>
					{search.live && state === "reconnecting" ? (
						<Button variant="outline" onClick={() => retry()}>
							<RotateCw aria-hidden="true" data-icon="inline-start" />
							Reconnect
						</Button>
					) : null}
				</div>
			</div>

			<div className="log__filters">
				<Select
					items={LEVEL_ITEMS}
					value={search.level ?? ALL}
					onValueChange={(next: string | null) => {
						if (next === null) return;
						setSearch({
							level:
								next === ALL
									? undefined
									: logsSearchSchema.shape.level.parse(next),
						});
					}}
				>
					<SelectTrigger
						className="log-level-filter"
						aria-label="Filter by level"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>All levels</SelectItem>
						{LOG_LEVELS.map((level) => (
							<SelectItem key={level} value={level}>
								{level}
							</SelectItem>
						))}
					</SelectContent>
				</Select>

				<FilterInput label="Filter by domain" box={domainBox} />
				<FilterInput label="Filter by outcome" box={outcomeBox} />
			</div>

			<div className="log__tail">
				<div className="log__scroll" ref={scrollRef} onScroll={onScroll}>
					{view.length === 0 ? (
						<div className="domain-empty">
							<p className="domain-empty__title">
								{filters === null
									? "No log lines yet"
									: "No log lines match these filters"}
							</p>
							<p className="domain-empty__body">
								{filters === null
									? search.live
										? "Lines appear here as the app logs them."
										: "The tail is paused. Watch live logs to stream lines."
									: search.live
										? `Filtered to ${filters}.`
										: `Filtered to ${filters}. The tail is paused.`}
							</p>
							{filters === null ? null : (
								<Button variant="outline" size="sm" onClick={clearFilters}>
									Clear filters
								</Button>
							)}
						</div>
					) : (
						<>
							<div className="log-row__summary log-head" aria-hidden="true">
								<span>Time</span>
								<span>Level</span>
								<span>Source</span>
								<span>Request</span>
								<span className="log-row__number">Status</span>
								<span className="log-row__number">Duration</span>
								<span>Message</span>
								<span>Request ID</span>
							</div>
							{view.map((row, index) => (
								<details key={index} className="log-row">
									<summary className="log-row__summary">
										<time
											className="log-row__time"
											title={row.time ?? undefined}
										>
											{formatStreamTime(row.time)}
										</time>
										<Badge
											variant="secondary"
											className="domain-status log-level-badge"
											data-tone={levelTone(row.level)}
										>
											{row.level}
										</Badge>
										<span
											className="log-row__source"
											title={row.domain ?? undefined}
											translate="no"
										>
											{orDash(row.source)}
										</span>
										<span
											className="log-row__request"
											title={requestText(row) ?? undefined}
											translate="no"
										>
											{row.route !== null && row.method !== null ? (
												<HttpRoute method={row.method} url={row.route} />
											) : (
												orDash(requestText(row))
											)}
										</span>
										<span className="log-row__number log-row__status">
											{row.statusCode === null ? (
												"—"
											) : (
												<StatusBadge tone={responseCodeTone(row.statusCode)}>
													{String(row.statusCode)}
												</StatusBadge>
											)}
										</span>
										<span className="log-row__number log-row__duration">
											{row.durationMs === null
												? "—"
												: formatDuration(row.durationMs)}
										</span>
										<span
											className="log-row__message"
											title={row.message ?? undefined}
										>
											{orDash(row.message)}
										</span>
										<span
											className="log-row__request-id"
											title={row.requestId ?? undefined}
											translate="no"
										>
											{orDash(row.requestId)}
										</span>
									</summary>
									<JsonCode
										className="log-row__json"
										value={JSON.stringify(row.rest, null, 2)}
									/>
								</details>
							))}
						</>
					)}
				</div>

				{pinned ? null : (
					<Button
						variant="secondary"
						size="sm"
						className="log__jump"
						onClick={jumpToLatest}
					>
						<ArrowDown aria-hidden="true" data-icon="inline-start" />
						Jump to latest
					</Button>
				)}
			</div>

			<p className="log__note">
				The tail keeps the last {LOG_ROWS_MAX} lines; older lines scroll off.
			</p>
		</div>
	);
};
