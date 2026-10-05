"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "./cn";
import { FrameDots } from "./frame";

export interface HighlightedFile {
	name: string;
	html: string;
}

export function CodeWindowView({
	files,
	defaultFile,
	label,
}: {
	files: HighlightedFile[];
	defaultFile?: string;
	label: string;
}) {
	const baseId = useId();
	const [current, setCurrent] = useState(() =>
		Math.max(
			0,
			files.findIndex((file) => file.name === defaultFile),
		),
	);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const tabbed = files.length > 1;
	const file = files[current];

	function select(index: number) {
		setCurrent(index);
		tabRefs.current[index]?.focus();
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = files.length - 1;
		const next =
			event.key === "ArrowRight"
				? current === last
					? 0
					: current + 1
				: event.key === "ArrowLeft"
					? current === 0
						? last
						: current - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		select(next);
	}

	return (
		<div
			role="region"
			aria-label={label}
			className="code-window overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] text-[#e1e4e8] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.6)]"
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
				<FrameDots />
				{tabbed ? (
					<div
						role="tablist"
						aria-label={label}
						onKeyDown={onKeyDown}
						className="flex min-w-0 gap-2 overflow-x-auto"
					>
						{files.map((item, index) => {
							const selected = index === current;
							return (
								<button
									key={item.name}
									ref={(node) => {
										tabRefs.current[index] = node;
									}}
									id={`${baseId}-tab-${index}`}
									type="button"
									role="tab"
									aria-selected={selected}
									aria-controls={`${baseId}-panel`}
									tabIndex={selected ? 0 : -1}
									onClick={() => setCurrent(index)}
									className={cn(
										"relative inline-flex min-h-11 shrink-0 items-center px-3 font-mono text-xs transition-colors",
										selected
											? "text-white"
											: "text-white/55 hover:text-white/85",
									)}
								>
									{item.name}
									{selected ? (
										<span
											aria-hidden="true"
											className="absolute inset-x-3 bottom-0 h-px bg-brand"
										/>
									) : null}
								</button>
							);
						})}
					</div>
				) : (
					<span className="truncate font-mono text-xs">{file?.name}</span>
				)}
			</div>
			{file ? (
				<div
					id={`${baseId}-panel`}
					role={tabbed ? "tabpanel" : undefined}
					aria-labelledby={tabbed ? `${baseId}-tab-${current}` : undefined}
					aria-label={tabbed ? undefined : file.name}
					tabIndex={0}
					className="max-h-[min(70vh,34rem)] overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
				>
					{/* Every file shares one grid cell, so the window keeps the tallest file's size on every tab. */}
					<div className="grid">
						{files.map((item, index) => {
							const active = index === current;
							return (
								<div
									key={item.name}
									aria-hidden={active ? undefined : true}
									inert={!active}
									data-active={active ? "" : undefined}
									className="code-window__file [grid-area:1/1] min-w-0"
									dangerouslySetInnerHTML={{ __html: item.html }}
								/>
							);
						})}
					</div>
				</div>
			) : null}
		</div>
	);
}
