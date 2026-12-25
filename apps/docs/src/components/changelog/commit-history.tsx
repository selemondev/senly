"use client";

import { Button } from "@senly/ui/react/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	ArrowUpRight,
	CalendarDays,
	ChevronLeft,
	ChevronRight,
	GitCommitHorizontal,
	Package,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ChangelogSearch } from "./search";

type Commit = {
	hash: string;
	date: string;
	subject: string;
	title?: string;
	area: string;
};

const dateFormat = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});
const monthFormat = new Intl.DateTimeFormat("en-US", {
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});
const compactMonth = new Intl.DateTimeFormat("en-US", {
	month: "short",
	year: "numeric",
	timeZone: "UTC",
});
const perPage = 50;
const preview = 4;
const number = new Intl.NumberFormat("en-US");

const toolbarLayout =
	"sticky top-14 z-10 flex flex-wrap items-center gap-3 border-b border-fd-border bg-fd-background py-4 md:py-5";
const filtersLayout =
	"grid min-w-0 flex-1 basis-full grid-cols-[minmax(0,1fr)_7rem] sm:grid-cols-2 gap-2 lg:basis-auto lg:grid-cols-[minmax(12rem,16rem)_11rem_11rem] lg:gap-3";
const sectionLayout =
	"grid min-w-0 items-start gap-3 border-b border-fd-border py-7 last:border-0 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-12 lg:py-10";
const entryLayout =
	"group relative pb-6 last:pb-0 lg:pl-9 lg:not-last:before:absolute lg:not-last:before:top-3 lg:not-last:before:left-0 lg:not-last:before:-bottom-3 lg:not-last:before:w-px lg:not-last:before:bg-fd-border";

function CommitSkeleton() {
	return (
		<div role="status">
			<span className="sr-only">Loading commits…</span>
			<div aria-hidden="true" className="commit-skeleton">
				<div className={toolbarLayout}>
					<div className={filtersLayout}>
						<Skeleton className="col-span-2 h-8 lg:col-span-1" />
						<Skeleton className="h-8" />
						<Skeleton className="h-8" />
					</div>
					<div className="flex h-5 w-full items-center lg:w-auto">
						<Skeleton className="h-3 w-24" />
					</div>
				</div>
				<div className={sectionLayout}>
					<div className="flex items-center gap-3 lg:flex-col lg:items-start lg:gap-2">
						<Skeleton className="my-1 h-5 w-24 sm:my-1.5" />
						<Skeleton className="h-3 w-20" />
					</div>
					<div>
						<div>
							{["w-11/12", "w-3/4", "w-5/6", "w-2/3"].map((width) => (
								<div key={width} className={entryLayout}>
									<GitCommitHorizontal
										aria-hidden="true"
										className="absolute top-0.5 -left-2.5 hidden size-5 bg-fd-background text-fd-border lg:block"
									/>
									<div className="flex h-6 items-center">
										<Skeleton className={`h-4 ${width}`} />
									</div>
									<div className="flex h-6 items-center sm:hidden">
										<Skeleton className="h-4 w-1/2" />
									</div>
									<div className="mt-1 flex h-5 items-center gap-3">
										<Skeleton className="h-3 w-24" />
										<Skeleton className="h-3 w-20" />
									</div>
								</div>
							))}
						</div>
						<Skeleton className="mt-5 h-8 w-44 lg:ml-9" />
					</div>
				</div>
			</div>
		</div>
	);
}

export function CommitHistory() {
	const [commits, setCommits] = useState<Commit[]>();
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (failed) return;
		const controller = new AbortController();
		async function load() {
			const response = await fetch("/changelog/commits.json", {
				signal: controller.signal,
			});
			if (!response.ok) throw new Error(response.statusText);
			const data = await response.json();
			if (!Array.isArray(data) || !data.length)
				throw new Error("Missing commits");
			setCommits(data);
		}
		load().catch(() => {
			if (!controller.signal.aborted) setFailed(true);
		});
		return () => controller.abort();
	}, [failed]);
	if (failed)
		return (
			<div role="alert" className="flex items-center gap-3 py-8 text-sm">
				Commits failed to load. Try again.{" "}
				<Button variant="outline" onClick={() => setFailed(false)}>
					Retry
				</Button>
			</div>
		);
	if (!commits) return <CommitSkeleton />;
	return <Archive commits={commits} />;
}

function Archive({ commits }: { commits: Commit[] }) {
	const [area, setArea] = useState("All areas");
	const [month, setMonth] = useState("All months");
	const [query, setQuery] = useState("");
	const [page, setPage] = useState(0);
	const search = useRef<HTMLInputElement>(null);
	const toolbar = useRef<HTMLDivElement>(null);
	const areas = useMemo(
		() => [...new Set(commits.map((c) => c.area))].sort(),
		[commits],
	);
	const months = useMemo(
		() => [...new Set(commits.map((c) => c.date.slice(0, 7)))],
		[commits],
	);
	const term = query.trim().toLowerCase();
	const overview = area === "All areas";
	const filtered = useMemo(
		() =>
			commits.filter(
				(c) =>
					(area === "All areas" || area === c.area) &&
					(month === "All months" || c.date.startsWith(month)) &&
					(!term ||
						c.hash.startsWith(term) ||
						[c.subject, c.title, c.area, c.date]
							.join(" ")
							.toLowerCase()
							.includes(term)),
			),
		[area, month, term, commits],
	);
	const groups = new Map<string, Commit[]>();
	for (const commit of filtered) {
		const group = groups.get(commit.area);
		if (group) group.push(commit);
		else groups.set(commit.area, [commit]);
	}
	const offset = page * perPage;
	function show(next = 0) {
		setPage(next);
		if ((toolbar.current?.getBoundingClientRect().top ?? 0) < 64)
			toolbar.current?.scrollIntoView({ block: "start" });
	}
	function clear() {
		setQuery("");
		setArea("All areas");
		setMonth("All months");
		show();
		search.current?.focus({ preventScroll: true });
	}
	return (
		<div ref={toolbar} className="scroll-mt-14">
			<div className={`changelog-accent ${toolbarLayout}`}>
				<search aria-label="Commits" className={filtersLayout}>
					<div className="col-span-2 lg:col-span-1">
						<ChangelogSearch
							search={search}
							label="Search by subject or hash"
							query={query}
							onChange={(value) => {
								setQuery(value);
								show();
							}}
						/>
					</div>
					<Select
						value={area}
						onValueChange={(value) => {
							if (value) {
								setArea(value);
								show();
							}
						}}
					>
						<SelectTrigger aria-label="Filter by area">
							<Package
								aria-hidden="true"
								className={
									overview
										? "hidden size-4 shrink-0 text-fd-muted-foreground sm:block"
										: "hidden size-4 shrink-0 text-brand-text sm:block"
								}
							/>
							<SelectValue className="min-w-0 flex-1 truncate text-left" />
						</SelectTrigger>
						<SelectContent portal={false}>
							{["All areas", ...areas].map((name) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={month}
						onValueChange={(value) => {
							if (value) {
								setMonth(value);
								show();
							}
						}}
					>
						<SelectTrigger aria-label="Month">
							<CalendarDays
								aria-hidden="true"
								className={
									month === "All months"
										? "hidden size-4 shrink-0 text-fd-muted-foreground sm:block"
										: "hidden size-4 shrink-0 text-brand-text sm:block"
								}
							/>
							<SelectValue className="min-w-0 flex-1 truncate text-left">
								{month === "All months" ? (
									month
								) : (
									<>
										<span className="sm:hidden">
											{compactMonth.format(new Date(month))}
										</span>
										<span className="hidden sm:inline">
											{monthFormat.format(new Date(month))}
										</span>
									</>
								)}
							</SelectValue>
						</SelectTrigger>
						<SelectContent portal={false}>
							<SelectItem value="All months">All months</SelectItem>
							{months.map((m) => (
								<SelectItem key={m} value={m}>
									{monthFormat.format(new Date(m))}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</search>
				<div className="flex w-full flex-wrap items-center justify-between gap-3 lg:w-auto">
					<span
						role="status"
						className="text-sm text-fd-muted-foreground tabular-nums"
					>
						{!overview && filtered.length > perPage && (
							<>
								{number.format(offset + 1)}–
								{number.format(Math.min(offset + perPage, filtered.length))}{" "}
								/{" "}
							</>
						)}
						{number.format(filtered.length)}{" "}
						{filtered.length === 1 ? "commit" : "commits"}
					</span>
					{!overview && filtered.length > perPage && (
						<div className="flex gap-1">
							<Button
								variant="outline"
								size="icon"
								aria-label="Newer"
								title="Newer"
								disabled={page === 0}
								onClick={() => show(page - 1)}
							>
								<ChevronLeft aria-hidden="true" />
							</Button>
							<Button
								variant="outline"
								size="icon"
								aria-label="Older"
								title="Older"
								disabled={offset + perPage >= filtered.length}
								onClick={() => show(page + 1)}
							>
								<ChevronRight aria-hidden="true" />
							</Button>
						</div>
					)}
				</div>
			</div>
			{!filtered.length && (
				<div className="flex flex-col items-start gap-4 py-12">
					<h2 className="font-display text-2xl font-medium">
						No matching commits.
					</h2>
					<Button variant="outline" onClick={clear}>
						Clear filters
					</Button>
				</div>
			)}
			{[...groups].map(([name, rows]) => (
				<section key={name} aria-label={name} className={sectionLayout}>
					<div className="flex flex-wrap items-center gap-3 lg:sticky lg:top-40 lg:flex-col lg:items-start lg:gap-1">
						<h2 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">
							{name}
						</h2>
						{overview && (
							<span className="text-sm text-fd-muted-foreground tabular-nums">
								{number.format(rows.length)}{" "}
								{rows.length === 1 ? "commit" : "commits"}
							</span>
						)}
					</div>
					<div className="min-w-0">
						<ul>
							{rows
								.slice(offset, offset + (overview ? preview : perPage))
								.map((c) => (
									<li key={c.hash} className={entryLayout}>
										<GitCommitHorizontal
											aria-hidden="true"
											className="absolute top-0.5 -left-2.5 hidden size-5 bg-fd-background text-fd-muted-foreground group-first:text-brand-text lg:block"
										/>
										<a
											href={`https://github.com/selemondev/senly/commit/${c.hash}`}
											className="block scroll-mt-64 rounded-sm hover:text-brand-text focus-visible:outline-2 focus-visible:outline-brand-text"
											target="_blank"
											rel="noreferrer"
										>
											<span className="text-base leading-6 font-medium wrap-anywhere">
												{c.title ?? c.subject}
											</span>
											<span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fd-muted-foreground">
												<time dateTime={c.date} className="tabular-nums">
													{dateFormat.format(new Date(c.date))}
												</time>
												{c.title && <span>{c.subject.split(" from ")[0]}</span>}
												<span className="inline-flex items-center gap-1 font-mono text-xs text-brand-text">
													{c.hash.slice(0, 9)}{" "}
													<ArrowUpRight
														className="size-3.5"
														aria-hidden="true"
													/>
												</span>
											</span>
										</a>
									</li>
								))}
						</ul>
						{overview && rows.length > preview && (
							<div className="changelog-accent mt-5 lg:pl-9">
								<Button
									variant="outline"
									onClick={() => {
										setArea(name);
										show();
										search.current?.focus({ preventScroll: true });
									}}
								>
									View all {name} commits <ChevronRight aria-hidden="true" />
								</Button>
							</div>
						)}
					</div>
				</section>
			))}
		</div>
	);
}
