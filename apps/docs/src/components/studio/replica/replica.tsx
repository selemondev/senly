"use client";

import {
	type FocusEvent,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useId,
	useReducer,
	useRef,
} from "react";

import { cn } from "@/components/landing/kit/cn";

import { StudioFrame } from "../frame";
import { NAV_GROUPS, type RouteId } from "../types";
import { Icon, type IconName, Kbd } from "../ui";
import { Palette } from "./palette";
import { VIEWS } from "./views";

const ICONS = {
	customers: "users",
	subscriptions: "refresh",
	invoices: "file",
	usage: "gauge",
	events: "zap",
	webhooks: "webhook",
	logs: "history",
	tables: "grid",
	sql: "terminal",
} as const satisfies Record<RouteId, IconName>;

const GO_KEYS: Partial<Record<string, RouteId>> = Object.fromEntries(
	NAV_GROUPS.flatMap((group) =>
		group.items.map((item) => [item.goKey.toUpperCase(), item.id]),
	),
);

const SEQUENCE_MS = 1200;

const DEFAULT_HEIGHT = "h-[34rem] sm:h-[38rem] lg:h-[42rem]";

const FOCUS_RING =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

interface State {
	route: RouteId;
	/** Bumped by every navigate action, the current route included, so the view remounts at its list. */
	navigations: number;
	paletteOpen: boolean;
	paletteOpenCount: number;
	sidebarOpen: boolean;
	pendingG: boolean;
}

type Action =
	| { type: "navigate"; route: RouteId }
	| { type: "openPalette" }
	| { type: "closePalette" }
	| { type: "toggleSidebar" }
	| { type: "closeSidebar" }
	| { type: "armG" }
	| { type: "clearG" };

function reducer(state: State, action: Action): State {
	switch (action.type) {
		case "navigate":
			return {
				...state,
				route: action.route,
				navigations: state.navigations + 1,
				paletteOpen: false,
				sidebarOpen: false,
				pendingG: false,
			};
		case "openPalette":
			return {
				...state,
				paletteOpen: true,
				paletteOpenCount: state.paletteOpenCount + 1,
				sidebarOpen: false,
				pendingG: false,
			};
		case "closePalette":
			return state.paletteOpen ? { ...state, paletteOpen: false } : state;
		case "toggleSidebar":
			return { ...state, sidebarOpen: !state.sidebarOpen };
		case "closeSidebar":
			return state.sidebarOpen ? { ...state, sidebarOpen: false } : state;
		case "armG":
			return state.pendingG ? state : { ...state, pendingG: true };
		case "clearG":
			return state.pendingG ? { ...state, pendingG: false } : state;
	}
}

const isTyping = (target: EventTarget): boolean =>
	target instanceof HTMLElement &&
	(target.isContentEditable ||
		target.closest("input, textarea, select") !== null);

const inModal = (target: EventTarget): boolean =>
	target instanceof Element &&
	target.closest('dialog, [role="dialog"], [role="alertdialog"]') !== null;

/** `className` replaces the default height classes, since the site's `cn` does not merge Tailwind conflicts. */
export function Replica({
	initialRoute = "customers",
	className,
}: {
	initialRoute?: RouteId;
	className?: string;
}) {
	const [state, dispatch] = useReducer(
		reducer,
		initialRoute,
		(route): State => ({
			route,
			navigations: 0,
			paletteOpen: false,
			paletteOpenCount: 0,
			sidebarOpen: false,
			pendingG: false,
		}),
	);
	const navId = useId();
	const groupId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const navRef = useRef<HTMLElement>(null);
	const mainRef = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLButtonElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const openerRef = useRef<HTMLElement | null>(null);

	const navigate = useCallback((route: RouteId) => {
		dispatch({ type: "navigate", route });
	}, []);

	useEffect(() => {
		if (!state.pendingG) return;
		const timer = setTimeout(() => dispatch({ type: "clearG" }), SEQUENCE_MS);
		return () => clearTimeout(timer);
	}, [state.pendingG]);

	// Like real Studio, a new page takes focus unless a dialog holds it or focus is elsewhere on the docs page.
	useEffect(() => {
		if (state.navigations === 0) return;
		const frame = requestAnimationFrame(() => {
			const root = rootRef.current;
			const main = mainRef.current;
			if (root === null || main === null) return;
			const focused = document.activeElement;
			if (focused !== null && focused !== document.body) {
				if (!root.contains(focused) || inModal(focused)) return;
			}
			main.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [state.navigations]);

	useEffect(() => {
		if (!state.sidebarOpen) return;
		navRef.current
			?.querySelector<HTMLElement>('[aria-current="page"]')
			?.focus({ preventScroll: true });
	}, [state.sidebarOpen]);

	const openPalette = (): void => {
		const focused = document.activeElement;
		openerRef.current =
			focused instanceof HTMLElement &&
			focused !== document.body &&
			rootRef.current?.contains(focused) === true
				? focused
				: null;
		dispatch({ type: "openPalette" });
	};

	// The opener may have been hidden with the drawer, so fall back to the trigger.
	const restoreFocus = (): void => {
		const opener = openerRef.current;
		openerRef.current = null;
		if (opener?.isConnected === true) {
			opener.focus({ preventScroll: true });
			if (document.activeElement === opener) return;
		}
		triggerRef.current?.focus({ preventScroll: true });
	};

	const closePalette = (restore: boolean): void => {
		dispatch({ type: "closePalette" });
		if (restore) restoreFocus();
		else openerRef.current = null;
	};

	// Focus goes back first, so the route effect sees it outside the closing dialog and moves it to the page.
	const choosePalette = (route: RouteId): void => {
		restoreFocus();
		navigate(route);
	};

	const closeSidebar = (): void => {
		dispatch({ type: "closeSidebar" });
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		if (event.defaultPrevented || event.nativeEvent.isComposing) return;
		const { key, target } = event;
		const mod = event.metaKey || event.ctrlKey;

		// Stopping propagation keeps the docs site's own search hotkey from firing too.
		if (mod && !event.altKey && !event.shiftKey && key.toLowerCase() === "k") {
			event.preventDefault();
			event.stopPropagation();
			if (!state.paletteOpen && !inModal(target)) openPalette();
			return;
		}

		if (key === "Escape") {
			if (state.pendingG) dispatch({ type: "clearG" });
			if (state.sidebarOpen) {
				event.preventDefault();
				closeSidebar();
				menuRef.current?.focus({ preventScroll: true });
			}
			return;
		}

		if (mod || event.altKey || key.length !== 1) return;
		if (isTyping(target) || inModal(target)) return;

		const letter = key.toUpperCase();
		if (state.pendingG) {
			const route = GO_KEYS[letter];
			if (route !== undefined) {
				event.preventDefault();
				navigate(route);
				return;
			}
			if (letter !== "G") dispatch({ type: "clearG" });
			return;
		}
		if (letter === "G") dispatch({ type: "armG" });
	};

	const onNavBlur = (event: FocusEvent<HTMLElement>): void => {
		const next = event.relatedTarget;
		if (next instanceof Node && navRef.current?.contains(next)) return;
		closeSidebar();
	};

	const View = VIEWS[state.route];

	return (
		<StudioFrame
			label="Senly Studio demo"
			className={className ?? DEFAULT_HEIGHT}
		>
			<div
				ref={rootRef}
				onKeyDown={onKeyDown}
				className="relative flex size-full min-h-0 text-fd-foreground"
			>
				<h2 className="sr-only">Senly Studio demo</h2>
				{state.sidebarOpen ? (
					<div
						aria-hidden="true"
						className="absolute inset-0 z-10 bg-fd-background/60 @min-[40rem]:hidden"
						onClick={closeSidebar}
					/>
				) : null}
				<nav
					ref={navRef}
					id={navId}
					aria-label="Studio"
					onBlur={onNavBlur}
					className={cn(
						"absolute inset-y-0 left-0 z-20 w-48 flex-col border-r border-fd-border bg-fd-card shadow-[8px_0_24px_-12px_rgb(0_0_0/0.18)]",
						"@min-[40rem]:static @min-[40rem]:z-auto @min-[40rem]:flex @min-[40rem]:w-44 @min-[40rem]:shrink-0 @min-[40rem]:bg-fd-muted/40 @min-[40rem]:shadow-none",
						state.sidebarOpen ? "flex" : "hidden",
					)}
				>
					<div className="flex h-10 shrink-0 items-center px-4 text-[12px] font-semibold">
						Senly Studio
					</div>
					<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pt-1 pb-3">
						{NAV_GROUPS.map((group) => {
							const labelId = `${groupId}-${group.label}`;
							return (
								<div key={group.label}>
									<p
										id={labelId}
										className="px-2 pb-1 text-[10.5px] font-medium text-fd-muted-foreground"
									>
										{group.label}
									</p>
									<ul
										aria-labelledby={labelId}
										className="flex flex-col gap-px"
									>
										{group.items.map((item) => {
											const active = item.id === state.route;
											return (
												<li key={item.id}>
													<button
														type="button"
														aria-current={active ? "page" : undefined}
														onClick={() => navigate(item.id)}
														className={cn(
															"flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
															active
																? "bg-fd-accent font-medium text-fd-accent-foreground"
																: "text-fd-muted-foreground hover:bg-fd-accent/60 hover:text-fd-foreground",
														)}
													>
														<Icon
															name={ICONS[item.id]}
															className="size-3.5 shrink-0"
														/>
														<span className="truncate">{item.label}</span>
													</button>
												</li>
											);
										})}
									</ul>
								</div>
							);
						})}
					</div>
				</nav>
				<div className="flex min-w-0 flex-1 flex-col">
					<div className="flex h-10 shrink-0 items-center gap-2 border-b border-fd-border px-3">
						<button
							ref={menuRef}
							type="button"
							aria-label="Navigation"
							aria-expanded={state.sidebarOpen}
							aria-controls={navId}
							onClick={() => dispatch({ type: "toggleSidebar" })}
							className={cn(
								"grid size-7 shrink-0 place-items-center rounded-md border border-fd-border bg-fd-card text-fd-muted-foreground transition-colors motion-reduce:transition-none hover:bg-fd-accent hover:text-fd-foreground @min-[40rem]:hidden",
								FOCUS_RING,
							)}
						>
							<Icon name="menu" className="size-3.5" />
						</button>
						<button
							ref={triggerRef}
							type="button"
							aria-label="Search actions"
							aria-haspopup="dialog"
							aria-keyshortcuts="Control+K Meta+K"
							onClick={openPalette}
							className={cn(
								"flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-fd-border bg-fd-card px-2 text-[11.5px] text-fd-muted-foreground transition-colors motion-reduce:transition-none hover:bg-fd-accent hover:text-fd-foreground",
								FOCUS_RING,
							)}
						>
							<Icon name="search" className="size-3.5 shrink-0" />
							<span className="truncate">Search actions</span>
							<span className="ml-1 hidden @min-[30rem]:inline-flex">
								<Kbd>Ctrl K</Kbd>
							</span>
						</button>
					</div>
					<div
						key={state.navigations}
						ref={mainRef}
						tabIndex={-1}
						className="min-h-0 flex-1 outline-none"
					>
						<View navigate={navigate} />
					</div>
				</div>
				<Palette
					open={state.paletteOpen}
					openCount={state.paletteOpenCount}
					onClose={closePalette}
					onChoose={choosePalette}
				/>
			</div>
		</StudioFrame>
	);
}
