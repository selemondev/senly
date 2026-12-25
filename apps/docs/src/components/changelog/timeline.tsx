"use client";

import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import {
	ArrowUpRight,
	FileText,
	GitCommitHorizontal,
	ListFilter,
	Package,
	Rss,
	Tag,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { senlyCommandInText } from "../../lib/inline-command";
import { type Brand, renderBrandText } from "../site/brand-label";
import { CommitHistory } from "./commit-history";
import { ChangelogSearch } from "./search";
import { packageName, releases, type Update } from "./updates";

import "./theme.css";

const dateFormat = new Intl.DateTimeFormat("en-US", {
	month: "long",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

const shortDate = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

const allUpdates = releases.flatMap((release) => release.updates);
const packages = [
	...new Set(allUpdates.flatMap((entry) => entry.packages)),
].sort();
const areas = [...new Set(allUpdates.map((entry) => entry.category))].filter(
	(area) => !packages.includes(area),
);
const kinds: Record<Update["kind"], string> = {
	Feature: "Features",
	Fix: "Fixes",
	"Breaking change": "Breaking changes",
};

function InvoiceComparison() {
	return (
		<Tabs defaultValue="open" className="mt-6 items-center">
			{(["open", "settled"] as const).map((value) => (
				<TabsContent keepMounted key={value} value={value} className="w-full">
					<div className="rounded-xl bg-brand-deep bg-[url('/home/hero-texture.webp')] bg-cover bg-center px-4 py-6 sm:p-10 lg:px-14 lg:py-12">
						<picture>
							<source
								media="(width < 40rem)"
								srcSet={`/changelog/${value}-sm.png`}
							/>
							<img
								className="mx-auto aspect-[366/308] w-full max-w-sm rounded-lg object-cover object-top shadow-xl sm:aspect-[676/252] sm:max-w-none"
								src={`/changelog/${value}.png`}
								alt={
									value === "open"
										? "Invoice ACME-0042 is Open with a Pay now button."
										: "Invoice ACME-0042 is Paid and has no Pay now button."
								}
								width={676}
								height={252}
							/>
						</picture>
					</div>
				</TabsContent>
			))}
			<TabsList className="changelog-accent" aria-label="Invoice status">
				<TabsTrigger value="open">Before payment</TabsTrigger>
				<TabsTrigger value="settled">After payment</TabsTrigger>
			</TabsList>
		</Tabs>
	);
}

const commandParts = new RegExp(`(${senlyCommandInText.source})`);

function entryText(text: string, brands: Set<Brand>) {
	return text.split(commandParts).map((part, index) =>
		index % 2 === 1 ? (
			<code key={index} className="inline-command text-fd-foreground">
				{part}
			</code>
		) : (
			renderBrandText(part, brands)
		),
	);
}

function Entry({ entry }: { entry: Update }) {
	const { slug, title, date, summary, details, href, category } = entry;
	const brands = new Set<Brand>();
	return (
		<article
			id={slug}
			aria-labelledby={`${slug}-title`}
			className="group relative scroll-mt-32 md:scroll-mt-20 pb-16 last:pb-0 lg:pl-9 lg:not-last:before:absolute lg:not-last:before:left-0 lg:not-last:before:top-4 lg:not-last:before:-bottom-4 lg:not-last:before:w-px lg:not-last:before:bg-fd-border"
		>
			<div className="flex min-h-8 items-center gap-2 sm:gap-3">
				<span
					aria-hidden="true"
					className="absolute -left-1 hidden size-2.5 rounded-full border-2 border-fd-muted-foreground bg-fd-background ring-4 ring-fd-background group-first:border-brand group-first:bg-brand group-target:border-brand group-target:bg-brand lg:block"
				/>
				<time
					className="text-sm font-medium text-fd-muted-foreground tabular-nums"
					dateTime={date}
				>
					<span className="hidden sm:inline">
						{dateFormat.format(new Date(date))}
					</span>
					<span className="sm:hidden">{shortDate.format(new Date(date))}</span>
				</time>
				<Badge variant="secondary">{category}</Badge>
				<div className="hidden sm:flex">
					<Badge variant="outline">{entry.kind}</Badge>
				</div>
				<div className="changelog-accent ml-auto">
					<CopyButton
						size="sm"
						subject="link"
						title="Copy link"
						aria-label={`Copy link to ${title}`}
						value={() =>
							new URL(`/changelog#${slug}`, window.location.origin).href
						}
					/>
				</div>
			</div>
			<h3
				id={`${slug}-title`}
				className="mt-3 font-display text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-3xl"
			>
				<a href={`#${slug}`} className="hover:text-brand-text">
					{title}
				</a>
			</h3>
			<p className="mt-3 max-w-[64ch] wrap-anywhere text-base leading-relaxed text-pretty text-fd-muted-foreground">
				{entryText(summary, brands)}
			</p>
			{slug === "portal-invoices" && <InvoiceComparison />}
			{slug === "schema-visualizer" && (
				<picture>
					<source
						media="(width < 40rem)"
						srcSet="/studio/shots/schema-diagram-mobile.webp"
						width={732}
						height={1036}
					/>
					<img
						src="/studio/shots/schema-diagram.webp"
						width={1808}
						height={858}
						loading="lazy"
						className="mt-6 h-auto w-full rounded-lg border border-fd-border"
						alt="Studio links customer_id on invoices to id on customers."
					/>
				</picture>
			)}
			<ul className="mt-5 list-disc space-y-1.5 pl-5 wrap-anywhere text-[0.9375rem] leading-relaxed text-pretty marker:text-fd-muted-foreground">
				{details.map((item) => (
					<li key={item} className="pl-1">
						{entryText(item, brands)}
					</li>
				))}
			</ul>
			<div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fd-muted-foreground">
				<span className="sm:hidden">
					<Badge variant="outline">{entry.kind}</Badge>
				</span>
				<Package aria-hidden="true" className="size-3.5" />
				{entry.packages.map((name) => (
					<code key={name} translate="no">
						{packageName(name)}
					</code>
				))}
			</div>
			<a
				className="mt-4 inline-flex min-h-7 items-center gap-1 text-sm font-medium text-brand-text hover:underline"
				href={href}
			>
				{entry.guide} <ArrowUpRight className="size-4" aria-hidden="true" />
			</a>
		</article>
	);
}

export function Timeline() {
	const [view, setView] = useState("notes");
	useEffect(() => {
		function syncView() {
			setView(window.location.hash === "#commits" ? "commits" : "notes");
		}
		syncView();
		window.addEventListener("hashchange", syncView);
		return () => window.removeEventListener("hashchange", syncView);
	}, []);
	return (
		<Tabs
			className="mx-auto max-w-5xl min-w-0 gap-0! pt-5"
			value={view}
			onValueChange={(value) => {
				const url = new URL(window.location.href);
				url.hash = value === "commits" ? "commits" : "";
				window.history.replaceState(window.history.state, "", url);
				setView(String(value));
			}}
		>
			<TabsList
				className="grid! w-full! grid-cols-[1.2fr_1fr] sm:w-64!"
				aria-label="Changelog views"
			>
				<TabsTrigger className="group" value="notes">
					<FileText
						aria-hidden="true"
						className="size-4 group-data-[active]:text-brand-text group-hover:text-brand-text"
					/>
					Release notes
				</TabsTrigger>
				<TabsTrigger className="group" value="commits">
					<GitCommitHorizontal
						aria-hidden="true"
						className="size-4 group-data-[active]:text-brand-text group-hover:text-brand-text"
					/>
					Commits
				</TabsTrigger>
			</TabsList>
			<TabsContent value="notes" keepMounted>
				<ReleaseNotes />
			</TabsContent>
			<TabsContent value="commits">
				<CommitHistory />
			</TabsContent>
		</Tabs>
	);
}

function ReleaseNotes() {
	const [query, setQuery] = useState("");
	const [change, setChange] = useState("All changes");
	const [selected, setSelected] = useState("All packages");
	const timeline = useRef<HTMLDivElement>(null);
	const search = useRef<HTMLInputElement>(null);
	function showResults() {
		const element = timeline.current;
		if (element && element.getBoundingClientRect().top < 64)
			element.scrollIntoView({ block: "start" });
	}

	function changeQuery(value: string) {
		setQuery(value);
		showResults();
	}

	function clearFilters() {
		setSelected("All packages");
		setChange("All changes");
		changeQuery("");
		search.current?.focus({ preventScroll: true });
	}

	const term = query.trim().toLowerCase();
	const matches = releases.map(({ version, unreleased, updates }) => ({
		version,
		unreleased,
		updates: updates.filter(
			(entry) =>
				(change === "All changes" ||
					kinds[entry.kind] === change ||
					entry.category === change) &&
				[
					`v${version}`,
					entry.title,
					entry.summary,
					entry.category,
					entry.kind,
					...entry.packages.map(packageName),
					dateFormat.format(new Date(entry.date)),
					...entry.details,
				]
					.join(" ")
					.toLowerCase()
					.includes(term),
		),
	}));

	const filtered = matches
		.map((release) => ({
			...release,
			updates:
				selected === "All packages"
					? release.updates
					: release.updates.filter((entry) =>
							entry.packages.includes(selected),
						),
		}))
		.filter((release) => release.updates.length);
	const count = filtered.reduce(
		(sum, release) => sum + release.updates.length,
		0,
	);
	const counts = new Map<string, number>();
	for (const entry of matches.flatMap((release) => release.updates)) {
		for (const name of entry.packages)
			counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const canClear =
		count > 0 && (selected !== "All packages" || change !== "All changes");
	return (
		<div ref={timeline} className="mx-auto max-w-5xl">
			<search
				aria-label="Filter updates"
				className="changelog-accent sticky top-14 z-10 grid grid-cols-[minmax(0,1fr)_5.25rem] items-center gap-x-3 gap-y-2 border-b border-fd-border bg-fd-background py-4 md:grid-cols-[minmax(10rem,16rem)_22rem_minmax(5.25rem,1fr)] md:gap-x-4 md:py-5"
			>
				<ChangelogSearch
					search={search}
					label="Search updates"
					query={query}
					onChange={changeQuery}
				/>

				<div className="col-span-full row-start-2 grid grid-cols-2 gap-2 md:col-span-1 md:row-start-auto md:gap-3">
					<Select
						value={selected}
						onValueChange={(next) => {
							if (!next) return;
							setSelected(next);
							showResults();
						}}
					>
						<SelectTrigger aria-label="Filter by package" title={selected}>
							<Package
								aria-hidden="true"
								className={
									selected === "All packages"
										? "hidden size-4 shrink-0 text-fd-muted-foreground sm:block"
										: "hidden size-4 shrink-0 text-brand-text sm:block"
								}
							/>
							<SelectValue className="flex-1 text-left">{selected}</SelectValue>
						</SelectTrigger>
						<SelectContent portal={false}>
							<SelectItem value="All packages">All packages</SelectItem>
							{packages.map((name) => (
								<SelectItem key={name} value={name}>
									<span className="block pr-6">{name}</span>
									<span
										aria-hidden="true"
										className="absolute top-1/2 right-3 -translate-y-1/2 text-xs text-fd-muted-foreground tabular-nums"
									>
										{counts.get(name) ?? 0}
									</span>
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={change}
						onValueChange={(next) => {
							if (!next) return;
							setChange(next);
							showResults();
						}}
					>
						<SelectTrigger aria-label="Filter by change" title={change}>
							<ListFilter
								aria-hidden="true"
								className={
									change === "All changes"
										? "hidden size-4 shrink-0 text-fd-muted-foreground sm:block"
										: "hidden size-4 shrink-0 text-brand-text sm:block"
								}
							/>
							<SelectValue className="flex-1 text-left" />
						</SelectTrigger>
						<SelectContent portal={false}>
							<SelectItem value="All changes">All changes</SelectItem>
							<SelectGroup>
								<SelectLabel>Change type</SelectLabel>
								{Object.values(kinds).map((label) => (
									<SelectItem key={label} value={label}>
										{label}
									</SelectItem>
								))}
							</SelectGroup>
							<SelectGroup>
								<SelectLabel>Product</SelectLabel>
								{areas.map((area) => (
									<SelectItem key={area} value={area}>
										{area}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</div>
				<div className="col-start-2 row-start-1 flex items-center justify-end gap-2 md:col-start-3 lg:gap-4">
					{canClear && (
						<Button
							variant="ghost"
							aria-label="Clear filters"
							title="Clear filters"
							onClick={clearFilters}
						>
							<X aria-hidden="true" />
							<span className="hidden lg:block">Clear filters</span>
						</Button>
					)}
					<a
						className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-2 text-sm font-medium hover:text-brand-text"
						href="/changelog.xml"
						target="_blank"
						rel="noreferrer"
						aria-label="RSS feed"
					>
						<Rss aria-hidden="true" className="size-4 text-brand-text" />
						<span className={canClear ? "hidden lg:block" : undefined}>
							RSS feed
						</span>
					</a>
				</div>
			</search>
			<span role="status" className="sr-only">
				{count} {count === 1 ? "update" : "updates"}
			</span>
			<div className="mt-7 md:mt-10">
				{filtered.map(({ version, unreleased, updates }) => (
					<section
						key={version}
						aria-label={`v${version}`}
						className="mb-16 grid min-w-0 items-start gap-5 last:mb-0 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-12"
					>
						<div className="flex min-w-0 flex-wrap items-center gap-3 lg:sticky lg:top-40 lg:flex-col lg:items-start">
							<h2
								id={`v${version}`}
								className="scroll-mt-32 font-display text-xl leading-8 font-semibold tracking-tight wrap-anywhere md:scroll-mt-20 sm:text-2xl"
							>
								<a
									href={`#v${version}`}
									className="flex items-center gap-2 hover:text-brand-text"
								>
									<Tag
										aria-hidden="true"
										className="hidden size-5 shrink-0 text-brand-text sm:block"
									/>
									v{version}
								</a>
							</h2>
							<div className="changelog-accent flex items-center gap-3">
								{unreleased && <Badge variant="secondary">Unreleased</Badge>}
								<span className="text-sm text-fd-muted-foreground tabular-nums">
									{updates.length} {updates.length === 1 ? "update" : "updates"}
								</span>
							</div>
						</div>
						<div className="min-w-0">
							{updates.map((entry) => (
								<Entry entry={entry} key={entry.slug} />
							))}
						</div>
					</section>
				))}
				{count === 0 && (
					<div className="changelog-accent flex flex-col items-start gap-4 py-12">
						<h2 className="font-display text-2xl font-medium wrap-anywhere">
							No matching updates
						</h2>
						<p className="max-w-full text-sm text-fd-muted-foreground wrap-anywhere">
							{[selected, change, query.trim()].filter(Boolean).join(" · ")}
						</p>
						<Button variant="outline" onClick={clearFilters}>
							Clear filters
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
