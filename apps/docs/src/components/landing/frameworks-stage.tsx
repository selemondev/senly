"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { CodeWindowView, type HighlightedFile } from "./kit/code-window-view";
import {
	loadFrameworkFiles,
	prefetchFrameworkFiles,
} from "./kit/framework-snippet-loader";
import { usePlayback } from "./kit/use-playback";

import "./frameworks.css";

export interface Framework {
	id: string;
	name: string;
	mark: { viewBox: string; body: string } | { src: string };
	files: HighlightedFile[];
}

export interface FrameworkGroup {
	label: string;
	frameworks: Framework[];
}

const ADVANCE_MS = 3500;

export function FrameworksStage({
	groups,
}: {
	groups: readonly FrameworkGroup[];
}) {
	const baseId = useId();
	const cardId = `${baseId}-card`;
	const rootRef = useRef<HTMLDivElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	const tileRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const frameworks = groups.flatMap((group) => group.frameworks);
	const [index, setIndex] = useState(0);
	const [stopped, setStopped] = useState(false);
	const [hovered, setHovered] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const playing = !stopped && !reduced && active && !hovered;
	const [loadedFiles, setLoadedFiles] = useState<
		Record<string, HighlightedFile[]>
	>({});
	const current = frameworks[index] ?? frameworks[0]!;
	const currentFiles = current.files.every((f) => f.node !== undefined)
		? current.files
		: (loadedFiles[current.id] ?? current.files);

	useEffect(() => {
		if (current.files.every((f) => f.node !== undefined)) return;
		if (loadedFiles[current.id]) return;
		let cancelled = false;
		void loadFrameworkFiles("dark", current.id).then((files) => {
			if (!cancelled && files.length > 0) {
				setLoadedFiles((prev) => ({ ...prev, [current.id]: files }));
			}
		});
		return () => {
			cancelled = true;
		};
	}, [current, loadedFiles]);

	useEffect(() => {
		if (!playing) return;
		const nextFramework = frameworks[(index + 1) % frameworks.length];
		if (nextFramework) prefetchFrameworkFiles("dark", nextFramework.id);
		const timer = setTimeout(
			() => setIndex((value) => (value + 1) % frameworks.length),
			ADVANCE_MS,
		);
		return () => clearTimeout(timer);
	}, [playing, index, frameworks]);

	function select(next: number) {
		setStopped(true);
		setIndex(next);
	}

	function onTileClick(next: number) {
		select(next);
		const card = cardRef.current;
		if (!card || window.matchMedia("(min-width: 64rem)").matches) return;
		const rect = card.getBoundingClientRect();
		if (rect.top >= 0 && rect.bottom <= window.innerHeight) return;
		card.scrollIntoView({
			behavior: reduced ? "auto" : "smooth",
			block: "nearest",
		});
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = frameworks.length - 1;
		const next =
			event.key === "ArrowRight" || event.key === "ArrowDown"
				? index === last
					? 0
					: index + 1
				: event.key === "ArrowLeft" || event.key === "ArrowUp"
					? index === 0
						? last
						: index - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		select(next);
		tileRefs.current[next]?.focus();
	}

	let position = 0;
	return (
		<div
			ref={rootRef}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onPointerDown={() => setStopped(true)}
			onFocus={() => setStopped(true)}
			className="grid gap-8 lg:grid-cols-[minmax(0,45fr)_minmax(0,55fr)] lg:items-center lg:gap-12"
		>
			<div
				role="radiogroup"
				aria-label="Frameworks"
				onKeyDown={onKeyDown}
				className="flex min-w-0 flex-col gap-6"
			>
				{groups.map((group) => {
					const labelId = `${baseId}-${group.label.replaceAll(" ", "-")}`;
					return (
						<div
							key={group.label}
							role="group"
							aria-labelledby={labelId}
							className="flex flex-col gap-3"
						>
							<p id={labelId} className="text-sm text-fd-muted-foreground">
								{group.label}
							</p>
							<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
								{group.frameworks.map((framework) => {
									const at = position++;
									const checked = at === index;
									return (
										<button
											key={framework.id}
											ref={(node) => {
												tileRefs.current[at] = node;
											}}
											type="button"
											role="radio"
											aria-checked={checked}
											aria-controls={cardId}
											tabIndex={checked ? 0 : -1}
											onPointerEnter={() =>
												prefetchFrameworkFiles("dark", framework.id)
											}
											onFocus={() =>
												prefetchFrameworkFiles("dark", framework.id)
											}
											onClick={() => onTileClick(at)}
											className="frameworks-tile"
										>
											<span className="frameworks-tile__chip">
												{"src" in framework.mark ? (
													<img
														src={framework.mark.src}
														alt=""
														width={20}
														height={20}
														loading="lazy"
														decoding="async"
													/>
												) : (
													<svg
														aria-hidden="true"
														viewBox={framework.mark.viewBox}
														fill="currentColor"
														dangerouslySetInnerHTML={{
															__html: framework.mark.body,
														}}
													/>
												)}
											</span>
											<span className="truncate">{framework.name}</span>
										</button>
									);
								})}
							</div>
						</div>
					);
				})}
			</div>
			<div ref={cardRef} className="min-w-0 scroll-mt-24">
				<CodeWindowView
					id={cardId}
					label={`Senly with ${current.name}`}
					files={currentFiles}
					contentKey={current.id}
					steady={false}
					className="frameworks-card"
				/>
			</div>
		</div>
	);
}
