import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { getRouteApi } from "@tanstack/react-router";
import { ArrowDown, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { LogStreamQueryInput } from "../../../../src/lanes/system/contract";
import { JsonCode } from "../../components/json-code";
import { formatDateTime, orDash } from "../../lib/domain-format";
import { LOG_ROWS_MAX, useLogStream } from "../../lib/queries";
import type { StreamState } from "../../lib/queries";

import "../domain.css";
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

/** The level filter's "no filter" option — a Select needs a non-empty value. */
const ALL = "__all";

/** What the level trigger shows for each value; the raw value is not a label. */
const LEVEL_ITEMS = {
	[ALL]: "All levels",
	...Object.fromEntries(LOG_LEVELS.map((level) => [level, level])),
} satisfies Record<string, string>;

/** The debounce a filter box waits out before it re-cuts the stream. */
const FILTER_DEBOUNCE_MS = 250;

/** The slack, in pixels, that still counts as "at the bottom" of the tail. */
const FOLLOW_SLACK = 8;

/** The state's word beside the live dot for each connection state. */
const STATE_LABEL: Record<StreamState, string> = {
	connecting: "Connecting",
	open: "Live",
	reconnecting: "Reconnecting",
};

/** The action and its outcome as one cell, or `null` when the record has neither. */
const actionText = (row: LogRow): string | null =>
	[row.action, row.outcome]
		.filter((part): part is string => part !== null)
		.join(" · ") || null;

/**
 * A filter box whose keystrokes stay local and responsive while the URL write
 * — and with it the stream's re-cut — waits out a pause in the typing. The box
 * re-seeds from the URL when the value changes underneath it (a cleared link,
 * the back button) so it never disagrees with the rows on screen.
 */
const FilterInput = ({
	label,
	value,
	onCommit,
}: {
	label: string;
	value: string;
	onCommit: (next: string | undefined) => void;
}): ReactElement => {
	const [text, setText] = useState(value);

	useEffect(() => {
		setText(value);
	}, [value]);

	useEffect(() => {
		const timer = window.setTimeout(() => {
			const trimmed = text.trim();
			if (trimmed === value) return;
			onCommit(trimmed === "" ? undefined : trimmed);
		}, FILTER_DEBOUNCE_MS);
		return () => {
			window.clearTimeout(timer);
		};
	}, [text, value, onCommit]);

	return (
		<Input
			className="log-filter"
			value={text}
			placeholder={label}
			aria-label={label}
			spellCheck={false}
			autoComplete="off"
			onChange={(event) => setText(event.target.value)}
		/>
	);
};

export const LogsPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();

	const setSearch = (patch: Partial<LogsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// Only the three server-side facets cut the stream: a changed facet is a
	// new tail, while `live` switches this one off and on without re-cutting it.
	const query: LogStreamQueryInput = {
		level: search.level,
		domain: search.domain,
		outcome: search.outcome,
	};

	const { state, rows, retry } = useLogStream(query, search.live);
	const view = useMemo(() => rows.map(logRowFrom), [rows]);

	// `pinned` is the follow state, measured on scroll and read before an
	// append: while the reader sits at the bottom new rows keep it there; the
	// moment they scroll up the tail stops chasing and offers a way back.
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

	const stateLabel = search.live ? STATE_LABEL[state] : "Paused";
	const filters = activeFilters(search);
	const clearFilters = (): void => {
		setSearch({ level: undefined, domain: undefined, outcome: undefined });
	};

	return (
		<div className="domain-list log">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Logs</h1>

				<div className="log__status">
					<span
						className="domain-live log__state"
						data-state={search.live ? state : undefined}
						role="status"
					>
						<span className="domain-live__dot" aria-hidden="true" />
						{stateLabel}
					</span>
					{search.live && state === "reconnecting" ? (
						<Button variant="outline" size="sm" onClick={() => retry()}>
							<RotateCw size={13} aria-hidden="true" />
							Reconnect
						</Button>
					) : null}
				</div>
			</div>

			<div className="log__filters">
				<Select
					items={LEVEL_ITEMS}
					value={search.level ?? ALL}
					onValueChange={(next: unknown) => {
						const value = String(next);
						setSearch({
							level:
								value === ALL
									? undefined
									: logsSearchSchema.shape.level.parse(value),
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

				<FilterInput
					label="Domain"
					value={search.domain ?? ""}
					onCommit={(next) => setSearch({ domain: next })}
				/>
				<FilterInput
					label="Outcome"
					value={search.outcome ?? ""}
					onCommit={(next) => setSearch({ outcome: next })}
				/>

				<Button
					variant={search.live ? "default" : "outline"}
					className="log__live"
					aria-pressed={search.live}
					onClick={() => setSearch({ live: !search.live })}
				>
					<span
						className="log__live-dot"
						data-live={search.live && state === "open"}
						aria-hidden="true"
					/>
					Live
				</Button>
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
										? "Lines appear here as your app logs them."
										: "The tail is paused. Turn Live on to stream lines."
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
						view.map((row, index) => (
							<details
								// A tail row has no id of its own; its place in the
								// capped buffer is its identity.
								// biome-ignore lint/suspicious/noArrayIndexKey: positional rows
								key={index}
								className="log-row"
							>
								<summary className="log-row__summary">
									<time className="log-row__time" title={row.time ?? undefined}>
										{formatDateTime(row.time)}
									</time>
									<Badge
										variant="secondary"
										className="log-level-badge"
										data-tone={levelTone(row.level)}
									>
										{row.level}
									</Badge>
									<span className="log-row__facets">
										<span
											className="log-row__domain"
											title={row.domain ?? undefined}
											translate="no"
										>
											{orDash(row.domain)}
										</span>
										<span
											className="log-row__action"
											title={actionText(row) ?? undefined}
											translate="no"
										>
											{orDash(actionText(row))}
										</span>
									</span>
									<span
										className="log-row__message"
										title={row.message ?? undefined}
									>
										{orDash(row.message)}
									</span>
								</summary>
								<JsonCode
									className="log-row__json"
									value={JSON.stringify(row.rest, null, 2)}
								/>
							</details>
						))
					)}
				</div>

				{pinned ? null : (
					<Button
						variant="secondary"
						size="sm"
						className="log__jump"
						onClick={jumpToLatest}
					>
						<ArrowDown size={13} aria-hidden="true" />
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
