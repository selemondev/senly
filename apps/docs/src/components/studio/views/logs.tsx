"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/components/landing/kit/cn";

import { LOGS } from "../fixture";
import type { LogLine, Tone, ViewProps } from "../types";
import { Badge, Button, formatTime, Icon, Muted, ViewHeader } from "../ui";

/** Real Studio offers debug too; the sample app logs none, so picking it shows the empty state. */
const LEVELS = ["debug", "info", "warn", "error"] as const;

const LEVEL_TONES = {
	info: "neutral",
	warn: "warning",
	error: "danger",
} as const satisfies Record<LogLine["level"], Tone>;

const LOG_ROWS_MAX = 500;

const FIELD =
	"h-6 rounded-md border border-fd-border bg-fd-card text-[10.5px] text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const OLDEST_FIRST: readonly LogLine[] = [...LOGS].sort((a, b) =>
	a.at.localeCompare(b.at),
);

export function LogsView(_props: ViewProps) {
	const [level, setLevel] = useState("");
	const [domain, setDomain] = useState("");
	const scrollRef = useRef<HTMLDivElement>(null);

	const term = domain.trim();
	const lines = useMemo(
		() =>
			OLDEST_FIRST.filter(
				(line) =>
					(level === "" || line.level === level) &&
					(term === "" || line.scope === term),
			),
		[level, term],
	);

	const filters = [
		level === "" ? null : `level ${level}`,
		term === "" ? null : `domain “${term}”`,
	]
		.filter((part): part is string => part !== null)
		.join(", ");

	// The tail reads oldest to newest, so a new filter lands on the latest lines like the real one.
	useEffect(() => {
		const element = scrollRef.current;
		if (element !== null) element.scrollTop = element.scrollHeight;
	}, [lines]);

	const clearFilters = () => {
		setLevel("");
		setDomain("");
	};

	return (
		<div className="flex size-full min-h-0 flex-col">
			<ViewHeader title="Logs" />

			<div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2">
				<span className="relative inline-flex">
					<select
						value={level}
						onChange={(event) => setLevel(event.target.value)}
						aria-label="Filter by level"
						className={cn(FIELD, "appearance-none pr-6 pl-2")}
					>
						<option value="">All levels</option>
						{LEVELS.map((option) => (
							<option key={option} value={option}>
								{option}
							</option>
						))}
					</select>
					<Icon
						name="chevron"
						className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 text-fd-muted-foreground"
					/>
				</span>
				<input
					value={domain}
					onChange={(event) => setDomain(event.target.value)}
					placeholder="Filter by domain"
					aria-label="Filter by domain"
					spellCheck={false}
					autoComplete="off"
					className={cn(
						FIELD,
						"w-32 min-w-0 px-2 placeholder:text-fd-muted-foreground @min-[30rem]:w-44",
					)}
				/>
			</div>

			<div
				ref={scrollRef}
				className="mx-3 min-h-0 flex-1 overflow-auto rounded-lg border border-fd-border bg-fd-card"
			>
				{lines.length === 0 ? (
					<div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
						<p className="text-[12px] font-medium">
							{filters === ""
								? "No log lines yet"
								: "No log lines match these filters"}
						</p>
						<p className="text-[11px] text-fd-muted-foreground">
							{filters === ""
								? "Lines appear here as the app logs them."
								: `Filtered to ${filters}.`}
						</p>
						{filters === "" ? null : (
							<Button size="sm" onClick={clearFilters} className="mt-1">
								Clear filters
							</Button>
						)}
					</div>
				) : (
					<ol aria-label="Log lines" className="font-mono text-[10.5px]">
						{lines.map((line) => (
							<li
								key={line.id}
								className="flex min-h-7 items-center gap-2 border-b border-fd-border px-2.5 py-1 last:border-b-0"
							>
								<time
									dateTime={line.at}
									className="hidden w-[5.5rem] shrink-0 text-fd-muted-foreground @min-[26rem]:block"
								>
									{formatTime(line.at)}
								</time>
								<span className="w-11 shrink-0">
									<Badge tone={LEVEL_TONES[line.level]}>{line.level}</Badge>
								</span>
								<span
									className="hidden w-32 shrink-0 truncate text-fd-muted-foreground @min-[34rem]:block"
									title={line.scope}
									translate="no"
								>
									{line.scope}
								</span>
								<span className="min-w-0 flex-1 truncate" title={line.message}>
									{line.message}
								</span>
							</li>
						))}
					</ol>
				)}
			</div>

			<p className="shrink-0 px-3 py-2 text-[10.5px]">
				<Muted>
					The tail keeps the last {LOG_ROWS_MAX} lines; older lines scroll off.
				</Muted>
			</p>
		</div>
	);
}
