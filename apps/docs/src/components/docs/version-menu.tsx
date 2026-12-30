"use client";

import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useState } from "react";
import { z } from "zod";

import { VERSION_KEY, type VersionLink } from "../../lib/versions";

interface VersionProps {
	selected: string;
	latest: string;
	links: VersionLink[];
}

function rememberVersion(version: string) {
	try {
		localStorage.setItem(VERSION_KEY, version);
	} catch {
		return;
	}
}

export function VersionMenu({ selected, latest, links }: VersionProps) {
	const [open, setOpen] = useState(false);
	const [suffix, setSuffix] = useState("");
	return (
		<DropdownMenu
			open={open}
			onOpenChange={(value) => {
				if (value) {
					const params = new URLSearchParams(location.search);
					params.delete("unavailable");
					setSuffix((params.size ? `?${params}` : "") + location.hash);
				}
				setOpen(value);
			}}
		>
			<DropdownMenuTrigger
				data-version-trigger=""
				aria-label={`API version ${selected}, change version`}
			>
				{selected}
				<ChevronDown aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" data-version-menu="">
				<DropdownMenuLabel data-version-heading="">
					API version
				</DropdownMenuLabel>
				{links.map(({ version, href, available }) => (
					<DropdownMenuItem
						key={version}
						render={<a href={available ? href + suffix : href} />}
						aria-current={version === selected ? "page" : undefined}
						data-active={version === selected}
						onClick={() => rememberVersion(version)}
					>
						{version}
						<span data-version-tag="">
							{!available
								? "Quickstart"
								: version === latest
									? "Latest"
									: "Supported"}
						</span>
						{version === selected && <Check aria-hidden="true" />}
					</DropdownMenuItem>
				))}
				<p data-version-note="">
					Match the version in <code>createSenly()</code>.
				</p>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function VersionNotice({
	selected,
	latest,
	links,
	topic,
}: VersionProps & { topic: string }) {
	const [missing, setMissing] = useState(false);
	const [open, setOpen] = useState(false);
	const [lines, setLines] = useState<{ offset: number; line: string }[]>();
	const [failed, setFailed] = useState(false);
	const id = useId();
	const target = links.find((link) => link.version === latest);
	useEffect(() => {
		if (topic === "/docs")
			setMissing(new URLSearchParams(location.search).has("unavailable"));
	}, [topic]);
	useEffect(() => {
		if (!open || lines) return;
		const controller = new AbortController();
		fetch(`/docs-changes/${selected}${topic}.json`, {
			signal: controller.signal,
		})
			.then((response) => response.json())
			.then((data) =>
				setLines(
					z
						.array(z.string())
						.parse(data)
						.map((line, offset) => ({ line, offset })),
				),
			)
			.catch(() => {
				if (!controller.signal.aborted) setFailed(true);
			});
		return () => controller.abort();
	}, [open, lines, selected, topic]);
	if (selected === latest && !missing) return null;
	return (
		<aside data-version-notice="" aria-label="API version">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
				<span>
					API <code>{selected}</code>
				</span>
				{missing && (
					<span role="status">Page unavailable in this version.</span>
				)}
				{selected !== latest && (
					<>
						{target?.available && (
							<Button
								variant="link"
								size="sm"
								aria-expanded={open}
								aria-controls={id}
								onClick={() => {
									setFailed(false);
									setOpen(!open);
								}}
							>
								{open ? "Hide changes" : "Compare changes"}
							</Button>
						)}
						<a href={target?.href} onClick={() => rememberVersion(latest)}>
							View latest version
						</a>
						<a href={`/docs/${latest}/payments#upgrade-an-existing-app`}>
							Upgrade guide
						</a>
					</>
				)}
			</div>
			<div id={id} hidden={!open} data-version-diff="">
				<p>
					{selected} → {latest}
				</p>
				{failed ? (
					<p role="alert">Could not load changes.</p>
				) : !lines ? (
					<p role="status">Loading changes…</p>
				) : lines.length === 0 ? (
					<p role="status">No changes on this page.</p>
				) : (
					<pre role="region" tabIndex={0} aria-label="Changes on this page">
						{lines.map(({ line, offset }) => (
							<span
								key={offset}
								data-change={
									line.startsWith("+") || line.startsWith("-")
										? line[0]
										: "section"
								}
							>
								{line}
								{"\n"}
							</span>
						))}
					</pre>
				)}
			</div>
		</aside>
	);
}

export function SavedVersion({ links }: { links: VersionLink[] }) {
	useLayoutEffect(() => {
		try {
			const saved = localStorage.getItem(VERSION_KEY);
			const link = links.find((item) => item.version === saved);
			if (link)
				location.replace(
					link.href + (link.available ? location.search + location.hash : ""),
				);
		} catch {
			return;
		}
	}, [links]);
	return null;
}
