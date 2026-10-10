"use client";

import {
	useLayoutEffect,
	useRef,
	type KeyboardEvent,
	type RefObject,
} from "react";

import { cn } from "@/components/landing/kit/cn";

export interface SwitcherItem {
	id: string;
	label: string;
}

export function tabId(baseId: string, id: string) {
	return `${baseId}-${id}-tab`;
}

export function Switcher({
	baseId,
	panelId,
	items,
	index,
	onSelect,
	progressRef,
	showProgress,
}: {
	baseId: string;
	panelId: string;
	items: readonly SwitcherItem[];
	index: number;
	onSelect: (index: number) => void;
	progressRef: RefObject<HTMLSpanElement | null>;
	showProgress: boolean;
}) {
	const listRef = useRef<HTMLDivElement>(null);
	const thumbRef = useRef<HTMLSpanElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

	// Labels differ in width, so the thumb takes the selected tab's measured box.
	useLayoutEffect(() => {
		const list = listRef.current;
		const thumb = thumbRef.current;
		if (!list || !thumb) return;
		const place = () => {
			const tab = tabRefs.current[index];
			if (!tab) return;
			thumb.style.width = `${tab.offsetWidth}px`;
			thumb.style.transform = `translateX(${tab.offsetLeft}px)`;
			const left = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
			list.scrollTo({ left, behavior: "smooth" });
		};
		// The strip scrolls without a bar, so an edge fades only on a side with more tabs to reach.
		const fade = () => {
			const before = list.scrollLeft > 1;
			const after = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
			if (before || after)
				list.dataset.fade = before && after ? "both" : before ? "start" : "end";
			else delete list.dataset.fade;
		};
		const update = () => {
			place();
			fade();
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(list);
		list.addEventListener("scroll", fade, { passive: true });
		return () => {
			observer.disconnect();
			list.removeEventListener("scroll", fade);
		};
	}, [index]);

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = items.length - 1;
		const next =
			event.key === "ArrowRight"
				? index === last
					? 0
					: index + 1
				: event.key === "ArrowLeft"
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
		onSelect(next);
		tabRefs.current[next]?.focus();
	}

	return (
		<div className="flex justify-center">
			<div className="flex max-w-full rounded-full bg-fd-muted shadow-[inset_0_0_0_1px_var(--color-fd-border)]">
				<div
					ref={listRef}
					role="tablist"
					aria-label="Billing models"
					onKeyDown={onKeyDown}
					className="scrollbar-none relative flex min-w-0 overflow-x-auto rounded-full p-1 data-[fade=both]:[mask-image:linear-gradient(to_right,transparent,#000_1.5rem,#000_calc(100%_-_1.5rem),transparent)] data-[fade=end]:[mask-image:linear-gradient(to_right,#000_calc(100%_-_1.5rem),transparent)] data-[fade=start]:[mask-image:linear-gradient(to_right,transparent,#000_1.5rem)]"
				>
					<span
						ref={thumbRef}
						aria-hidden="true"
						className="absolute top-1 bottom-1 left-0 overflow-hidden rounded-full bg-fd-background shadow-[0_0_0_1px_rgb(19_19_22/6%),0_1px_2px_-1px_rgb(19_19_22/6%),0_2px_4px_rgb(19_19_22/4%)] transition-[transform,width] duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none dark:bg-fd-accent dark:shadow-[0_0_0_1px_rgb(255_255_255/8%),0_1px_2px_rgb(0_0_0/40%)]"
					>
						{showProgress ? (
							<span className="absolute inset-x-4 bottom-0 h-0.5 overflow-hidden rounded-full">
								<span
									ref={progressRef}
									className="absolute inset-0 origin-left bg-brand"
									style={{ transform: "scaleX(0)" }}
								/>
							</span>
						) : null}
					</span>
					{items.map((item, itemIndex) => {
						const selected = itemIndex === index;
						return (
							<button
								key={item.id}
								ref={(node) => {
									tabRefs.current[itemIndex] = node;
								}}
								id={tabId(baseId, item.id)}
								type="button"
								role="tab"
								aria-selected={selected}
								aria-controls={panelId}
								tabIndex={selected ? 0 : -1}
								onClick={() => onSelect(itemIndex)}
								className={cn(
									"relative z-10 inline-flex min-h-10 shrink-0 items-center rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand sm:px-5 sm:text-sm motion-reduce:transition-none",
									selected
										? "text-fd-foreground"
										: "text-fd-muted-foreground hover:text-fd-foreground",
								)}
							>
								{item.label}
							</button>
						);
					})}
				</div>
			</div>
		</div>
	);
}
