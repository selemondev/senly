"use client";

import * as Twoslash from "fumadocs-twoslash/ui";
import { useEffect, useState } from "react";

import { EcosystemTileGrid } from "../landing/ecosystem-tile";
import { cn } from "../landing/kit/cn";
import {
	CodeWindowView,
	type HighlightedFile,
} from "../landing/kit/code-window-view";
import {
	loadFrameworkFiles,
	prefetchFrameworkFiles,
} from "../landing/kit/framework-snippet-loader";

export interface FrameworkPickerItem {
	id: string;
	name: string;
	category: string;
	palette: string;
	mark: { viewBox: string; body: string } | { src: string };
	files: HighlightedFile[];
}

export function FrameworkMark({
	mark,
	className,
}: {
	mark: FrameworkPickerItem["mark"];
	className?: string;
}) {
	if ("src" in mark) {
		return (
			<img
				src={mark.src}
				alt=""
				aria-hidden="true"
				className={cn("object-contain", className)}
			/>
		);
	}
	return (
		<svg
			aria-hidden="true"
			viewBox={mark.viewBox}
			fill="currentColor"
			className={className}
			dangerouslySetInnerHTML={{ __html: mark.body }}
		/>
	);
}

export function FrameworkPickerClient({
	items,
}: {
	items: readonly FrameworkPickerItem[];
}) {
	const [selectedId, setSelectedId] = useState(items[0]?.id ?? "nextjs");
	const [loadedFiles, setLoadedFiles] = useState<
		Record<string, HighlightedFile[]>
	>({});
	const selected = items.find((item) => item.id === selectedId) ?? items[0]!;
	const selectedFiles = selected.files.every((f) => f.node !== undefined)
		? selected.files
		: (loadedFiles[selected.id] ?? selected.files);

	useEffect(() => {
		if (selected.files.every((f) => f.node !== undefined)) return;
		if (loadedFiles[selected.id]) return;
		let cancelled = false;
		void loadFrameworkFiles("light", selected.id, Twoslash).then((files) => {
			if (!cancelled && files.length > 0) {
				setLoadedFiles((prev) => ({ ...prev, [selected.id]: files }));
			}
		});
		return () => {
			cancelled = true;
		};
	}, [selected, loadedFiles]);

	return (
		<div className="not-prose my-6 space-y-3">
			<div className="overflow-hidden rounded-xl border border-fd-border bg-fd-card">
				<EcosystemTileGrid>
					<ul
						aria-label="Supported frameworks and runtimes"
						className="relative grid grid-cols-3 border-t border-l border-fd-border sm:grid-cols-5"
					>
						{items.map((item) => {
							const active = item.id === selected.id;
							return (
								<li
									key={item.id}
									className="flex border-r border-b border-fd-border"
								>
									<button
										type="button"
										data-tile
										data-palette={item.palette}
										aria-pressed={active}
										onPointerEnter={() =>
											item.files.some((file) => file.node === undefined) &&
											prefetchFrameworkFiles("light", item.id, Twoslash)
										}
										onFocus={() =>
											item.files.some((file) => file.node === undefined) &&
											prefetchFrameworkFiles("light", item.id, Twoslash)
										}
										onClick={() => setSelectedId(item.id)}
										className={cn(
											"group relative flex h-24 w-full cursor-pointer flex-col items-center justify-center gap-2 px-2 text-center text-fd-foreground outline-none transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand sm:h-28",
											active &&
												"bg-[color-mix(in_srgb,var(--color-brand)_6%,var(--color-fd-card))]",
										)}
									>
										{active ? (
											<span
												aria-hidden="true"
												className="absolute inset-x-4 top-0 h-0.5 rounded-full bg-[var(--color-brand)]"
											/>
										) : null}
										<FrameworkMark
											mark={item.mark}
											className={cn(
												"h-7 w-7 transition-[translate] duration-300 motion-reduce:transition-none sm:h-8 sm:w-8",
												active
													? "translate-y-0"
													: "[@media(hover:hover)]:motion-safe:translate-y-2.5 group-hover:translate-y-0 group-focus-visible:translate-y-0",
											)}
										/>
										<span
											className={cn(
												"text-xs leading-tight font-medium text-balance transition-opacity duration-300 motion-reduce:transition-none",
												active
													? "text-[var(--docs-brand-text)] opacity-100"
													: "text-fd-muted-foreground [@media(hover:hover)]:motion-safe:opacity-0 group-hover:text-fd-foreground group-hover:opacity-100 group-hover:delay-75 group-focus-visible:opacity-100",
											)}
										>
											{item.name}
										</span>
									</button>
								</li>
							);
						})}
					</ul>
				</EcosystemTileGrid>
			</div>

			<div className="space-y-2">
				<p className="px-1 font-mono text-xs font-medium text-fd-muted-foreground">
					{selected.name} integration ({selected.category})
				</p>
				<CodeWindowView
					files={selectedFiles}
					contentKey={selected.id}
					steady={false}
					label={`${selected.name} integration`}
					className="docs-code-window"
				/>
			</div>
		</div>
	);
}
