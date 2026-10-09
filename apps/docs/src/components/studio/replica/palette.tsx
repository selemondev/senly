"use client";

import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
	type KeyboardEvent,
	type MouseEvent,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";

import { cn } from "@/components/landing/kit/cn";
import { usePrefersReducedMotion } from "@/components/landing/kit/use-playback";

import { NAV_GROUPS, type NavItem, type RouteId } from "../types";
import { Kbd } from "../ui";

const GROUP = "Navigation";

const ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

const actionLabel = (item: NavItem): string => `Go to ${item.label}`;

const matches = (item: NavItem, query: string): boolean => {
	if (query === "") return true;
	const needle = query.toLowerCase();
	return (
		actionLabel(item).toLowerCase().includes(needle) ||
		GROUP.toLowerCase().includes(needle)
	);
};

export interface PaletteProps {
	open: boolean;
	/** Changes on every open, so each open mounts a fresh panel even while the last one is still exiting. */
	openCount: number;
	/** `restoreFocus` is false when focus has already left the palette for another element. */
	onClose: (restoreFocus: boolean) => void;
	onChoose: (route: RouteId) => void;
}

/** The replica's command palette: a modal dialog drawn inside the replica, not portalled to the page. */
export function Palette({ open, openCount, onClose, onChoose }: PaletteProps) {
	const reduced = usePrefersReducedMotion();
	return (
		<AnimatePresence initial={false}>
			{open ? (
				<PalettePanel
					key={openCount}
					reduced={reduced}
					onClose={onClose}
					onChoose={onChoose}
				/>
			) : null}
		</AnimatePresence>
	);
}

function PalettePanel({
	reduced,
	onClose,
	onChoose,
}: {
	reduced: boolean;
	onClose: (restoreFocus: boolean) => void;
	onChoose: (route: RouteId) => void;
}) {
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const titleId = useId();
	const listId = useId();
	const groupId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	// The panel lingers during its exit animation, so a late blur must not close it a second time.
	const done = useRef(false);

	const visible = ITEMS.filter((item) => matches(item, query));
	const active = visible[Math.min(activeIndex, visible.length - 1)];
	const optionId = (item: NavItem): string => `${listId}-${item.id}`;

	useEffect(() => {
		inputRef.current?.focus({ preventScroll: true });
	}, []);

	// Scrolls only the list; `scrollIntoView` would also scroll the docs page around the replica.
	useEffect(() => {
		const list = listRef.current;
		if (list === null || active === undefined) return;
		const option = document.getElementById(`${listId}-${active.id}`);
		if (option === null) return;
		const top = option.offsetTop;
		const bottom = top + option.offsetHeight;
		if (top < list.scrollTop) list.scrollTop = top;
		else if (bottom > list.scrollTop + list.clientHeight) {
			list.scrollTop = bottom - list.clientHeight;
		}
	}, [active, listId]);

	const close = (restoreFocus: boolean): void => {
		if (done.current) return;
		done.current = true;
		onClose(restoreFocus);
	};

	const choose = (item: NavItem): void => {
		if (done.current) return;
		done.current = true;
		onChoose(item.id);
	};

	const move = (step: 1 | -1): void => {
		setActiveIndex((index) =>
			visible.length === 0
				? 0
				: (Math.min(index, visible.length - 1) + step + visible.length) %
					visible.length,
		);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		switch (event.key) {
			case "Escape":
				event.preventDefault();
				event.stopPropagation();
				close(true);
				return;
			case "Tab":
				event.preventDefault();
				inputRef.current?.focus();
				return;
			case "ArrowDown":
				event.preventDefault();
				move(1);
				return;
			case "ArrowUp":
				event.preventDefault();
				move(-1);
				return;
			case "Enter":
				event.preventDefault();
				if (active !== undefined) choose(active);
				return;
		}
	};

	// Focus leaving for the rest of the docs page closes the palette; a window switch keeps it open.
	const onBlur = (): void => {
		requestAnimationFrame(() => {
			const dialog = dialogRef.current;
			if (done.current || dialog === null || !document.hasFocus()) return;
			if (dialog.contains(document.activeElement)) return;
			close(false);
		});
	};

	const onScrimMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
		if (event.target === event.currentTarget) event.preventDefault();
	};

	const onScrimClick = (event: MouseEvent<HTMLDivElement>): void => {
		if (event.target === event.currentTarget) close(true);
	};

	const duration = reduced ? 0 : 0.14;
	const present = useIsPresent();

	return (
		<motion.div
			inert={!present}
			className="absolute inset-0 z-30 flex items-start justify-center bg-fd-background/70 px-4 pt-8"
			initial={reduced ? false : { opacity: 0 }}
			animate={{ opacity: 1 }}
			exit={{ opacity: 0 }}
			transition={{ duration }}
			onMouseDown={onScrimMouseDown}
			onClick={onScrimClick}
		>
			<motion.div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				tabIndex={-1}
				className="flex max-h-full w-full max-w-[22rem] flex-col gap-1.5 rounded-xl border border-fd-border bg-fd-popover p-2 text-fd-popover-foreground shadow-[0_16px_40px_-16px_rgb(0_0_0/0.25)] outline-none"
				initial={reduced ? false : { opacity: 0, y: -4, scale: 0.98 }}
				animate={{ opacity: 1, y: 0, scale: 1 }}
				exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
				transition={{ duration }}
				onKeyDown={onKeyDown}
				onBlur={onBlur}
			>
				<h2 id={titleId} className="sr-only">
					Command palette
				</h2>
				<input
					ref={inputRef}
					type="text"
					role="combobox"
					aria-label="Search actions"
					aria-expanded={visible.length > 0}
					aria-autocomplete="list"
					aria-controls={listId}
					aria-activedescendant={
						active === undefined ? undefined : optionId(active)
					}
					autoComplete="off"
					spellCheck={false}
					placeholder="Search actions"
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActiveIndex(0);
					}}
					className="h-8 w-full shrink-0 rounded-md border border-fd-border bg-fd-card px-2.5 text-base text-fd-foreground outline-none placeholder:text-fd-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand sm:text-[12px]"
				/>
				<div
					ref={listRef}
					id={listId}
					role="listbox"
					aria-label="Actions"
					className="relative min-h-0 overflow-y-auto"
				>
					{visible.length > 0 ? (
						<div role="group" aria-labelledby={groupId}>
							<div
								id={groupId}
								className="px-2.5 pt-1 pb-0.5 text-[9.5px] tracking-wider text-fd-muted-foreground uppercase"
							>
								{GROUP}
							</div>
							{visible.map((item, index) => {
								const selected = item.id === active?.id;
								return (
									<div
										key={item.id}
										id={optionId(item)}
										role="option"
										aria-selected={selected}
										className={cn(
											"flex h-7 cursor-default items-center justify-between gap-3 rounded-md px-2.5 text-[11.5px]",
											selected && "bg-fd-accent text-fd-accent-foreground",
										)}
										onMouseDown={(event) => event.preventDefault()}
										onMouseMove={() => {
											if (index !== activeIndex) setActiveIndex(index);
										}}
										onClick={() => choose(item)}
									>
										<span className="truncate">{actionLabel(item)}</span>
										<span
											aria-hidden="true"
											className="flex shrink-0 items-center gap-1 text-[10px] text-fd-muted-foreground"
										>
											<Kbd>G</Kbd>
											then
											<Kbd>{item.goKey}</Kbd>
										</span>
									</div>
								);
							})}
						</div>
					) : null}
				</div>
				{visible.length === 0 ? (
					<p className="px-2.5 py-2 text-[11px] text-fd-muted-foreground">
						No actions match “{query}”.
					</p>
				) : null}
			</motion.div>
		</motion.div>
	);
}
