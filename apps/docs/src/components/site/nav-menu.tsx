"use client";

import {
	BookOpen,
	Bot,
	ChevronDown,
	CreditCard,
	Database,
	DatabaseZap,
	FlaskConical,
	Layers,
	PanelsTopLeft,
	Puzzle,
	Rocket,
	ScanSearch,
	SquareTerminal,
	type LucideIcon,
} from "lucide-react";
import {
	useEffect,
	useId,
	useRef,
	useSyncExternalStore,
	type FocusEvent,
	type KeyboardEvent,
	type MouseEvent,
} from "react";

import {
	NAV_ITEM_CLASS,
	NAV_MENUS,
	type NavLinkId,
	type NavMenuData,
} from "./nav-data";

const ICONS = {
	components: PanelsTopLeft,
	studio: ScanSearch,
	schema: Database,
	cli: SquareTerminal,
	plugins: Puzzle,
	ai: Bot,
	quickstart: Rocket,
	checkout: CreditCard,
	migrations: DatabaseZap,
	"test-payments": FlaskConical,
	"cli-reference": BookOpen,
	frameworks: Layers,
} satisfies Record<NavLinkId, LucideIcon>;

/* Long enough to cross the gap between the trigger and the panel without it closing. */
const CLOSE_DELAY_MS = 120;

type MenuId = NavMenuData["id"];

/* One header menu is open at a time; moving between triggers swaps panels without a crossfade. */
let openMenu: MenuId | null = null;
let swapped = false;
const listeners = new Set<() => void>();

function setOpenMenu(next: MenuId | null) {
	if (next === openMenu) return;
	swapped = openMenu !== null && next !== null;
	openMenu = next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/**
 * One header dropdown, built as a disclosure: a button that shows a list of links.
 * Opens on hover for mouse users and on click or Enter for everyone else.
 */
export function NavMenu({ id }: { id: MenuId }) {
	const menu = NAV_MENUS.find((entry) => entry.id === id);
	const panelId = useId();
	const rootRef = useRef<HTMLLIElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const closeTimer = useRef<number | undefined>(undefined);
	const open = useSyncExternalStore(
		subscribe,
		() => openMenu === id,
		() => false,
	);
	const instant = useSyncExternalStore(
		subscribe,
		() => swapped,
		() => false,
	);

	useEffect(() => {
		if (!open) return;
		function onPointerDown(event: globalThis.PointerEvent) {
			if (
				event.target instanceof Node &&
				!rootRef.current?.contains(event.target)
			)
				close(id);
		}
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, id]);

	// Native listeners: hover only matters for a mouse, and React's synthetic enter event can miss
	// the first entry from a neighbouring element.
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		function onEnter(event: globalThis.PointerEvent) {
			if (event.pointerType !== "mouse") return;
			clearTimeout(closeTimer.current);
			setOpenMenu(id);
		}
		function onLeave(event: globalThis.PointerEvent) {
			if (event.pointerType !== "mouse") return;
			closeTimer.current = window.setTimeout(() => close(id), CLOSE_DELAY_MS);
		}
		root.addEventListener("pointerenter", onEnter);
		root.addEventListener("pointerleave", onLeave);
		return () => {
			root.removeEventListener("pointerenter", onEnter);
			root.removeEventListener("pointerleave", onLeave);
			clearTimeout(closeTimer.current);
		};
	}, [id]);

	if (!menu) return null;

	// A mouse has already opened the menu by hovering, so its click must not close it again.
	function onClick(event: MouseEvent) {
		const fromMouse =
			event.nativeEvent instanceof PointerEvent &&
			event.nativeEvent.pointerType === "mouse";
		setOpenMenu(fromMouse || !open ? id : null);
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key !== "Escape" || !open) return;
		close(id);
		buttonRef.current?.focus();
	}

	function onBlur(event: FocusEvent) {
		if (!rootRef.current?.contains(event.relatedTarget)) close(id);
	}

	return (
		<li
			ref={rootRef}
			className="relative list-none"
			onKeyDown={onKeyDown}
			onBlur={onBlur}
		>
			<button
				ref={buttonRef}
				type="button"
				aria-expanded={open}
				aria-controls={panelId}
				onClick={onClick}
				className={NAV_ITEM_CLASS}
			>
				{menu.text}
				<ChevronDown
					aria-hidden="true"
					className="size-3.5 transition-transform duration-200 motion-reduce:transition-none in-aria-expanded:rotate-180"
				/>
			</button>
			<div
				id={panelId}
				inert={!open}
				data-open={open ? "" : undefined}
				data-instant={instant ? "" : undefined}
				// pt-2 keeps the hover area continuous between the trigger and the panel.
				className="invisible absolute top-full left-0 z-50 pt-2 opacity-0 transition-[opacity,translate,visibility] duration-150 ease-out motion-reduce:transition-none data-instant:transition-none data-open:visible data-open:opacity-100 [&:not([data-open])]:-translate-y-1"
			>
				<div className="w-[23rem] rounded-xl border border-fd-border bg-fd-popover p-1.5 text-fd-popover-foreground shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-12px_rgb(0_0_0/0.18)]">
					<p className="px-2.5 pt-2 pb-1.5 font-mono text-[11px] tracking-[0.14em] text-fd-muted-foreground uppercase">
						{menu.text}
					</p>
					<ul>
						{menu.links.map((link) => {
							const Icon = ICONS[link.id];
							return (
								<li key={link.id}>
									<a
										href={link.url}
										onClick={() => close(id)}
										className="flex items-center gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-fd-accent focus-visible:bg-fd-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
									>
										<span className="grid size-8 shrink-0 place-items-center rounded-lg border border-fd-border bg-fd-card text-fd-foreground shadow-[0_1px_2px_rgb(0_0_0/0.05)]">
											<Icon aria-hidden="true" className="size-4" />
										</span>
										<span className="flex min-w-0 flex-col">
											<span className="text-sm font-medium text-fd-foreground">
												{link.text}
											</span>
											<span className="text-[13px] leading-snug text-pretty text-fd-muted-foreground">
												{link.description}
											</span>
										</span>
									</a>
								</li>
							);
						})}
					</ul>
				</div>
			</div>
		</li>
	);
}

function close(id: MenuId) {
	if (openMenu === id) setOpenMenu(null);
}
