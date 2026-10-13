import { Button, buttonVariants } from "@senly/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@senly/ui/collapsible";
import { Kbd } from "@senly/ui/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/popover";
import { Separator } from "@senly/ui/separator";
import { Sheet, SheetContent, SheetTitle } from "@senly/ui/sheet";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarTrigger,
} from "@senly/ui/sidebar";
import { Toaster } from "@senly/ui/toast";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import {
	Link,
	Outlet,
	useLocation,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import {
	ArrowUpRight,
	ChevronDown,
	ChevronRight,
	Moon,
	Search,
	Settings,
	Sun,
} from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { ReactElement, ReactNode, RefObject } from "react";

import type { Handshake } from "../lib/connector";
import { createDomainClient } from "../lib/domain-client";
import { useJobsAvailable } from "../lib/jobs-queries";
import { RAIL_OPEN_KEY, usePersistedFlag } from "../lib/persisted-flag";
import { useHandshake, useTestClocksEnabled } from "../lib/queries";
import { useTheme } from "../lib/theme";
import type { Theme } from "../lib/theme";
import {
	ActionHotkeys,
	isModalOpen,
	useRegisterActions,
} from "./action-registry";
import type { StudioAction } from "./action-registry";
import { CommandPalette } from "./command-palette";
import { ConnectionContext } from "./connection";
import { connectionBanner } from "./connection-banner";
import {
	ConnectorErrorState,
	ConnectorLoading,
	NotPairedState,
} from "./connection-states";
import { ForgetPairingDialog } from "./forget-pairing-dialog";
import {
	activeNavTo,
	isUnmatched,
	NAV_GROUPS,
	pageTitle,
	routableNavItems,
} from "./nav";
import type { NavGroup, NavIconHandle, NavItem } from "./nav";
import { PersonalizationDialog } from "./personalization";
import { ReportIssueDialog } from "./report-issue";
import { useSession } from "./session";
import type { StudioSession } from "./session";

const PALETTE_HOTKEY: RawHotkey = { key: "K", mod: true };
const THEME_HOTKEY: RawHotkey = { key: "L", mod: true, shift: true };

/** Matches the 48rem switch in `studio.css`, so the markup and the layout change on the same pixel. */
const COMPACT_QUERY = "(max-width: 47.99rem)";

const subscribeCompact = (onChange: () => void): (() => void) => {
	const query = window.matchMedia(COMPACT_QUERY);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
};

/** `activeNavTo` picks the longest matching destination, so exactly one row is active. */
const isNavActive = (pathname: string, to: string | undefined): boolean =>
	to !== undefined && activeNavTo(pathname) === to;

// A section is open on arrival when it is the API section or holds the current route.
// A section the reader clicked keeps their choice, or its own control would do nothing.
const DEFAULT_OPEN_SECTION = "api";

const isSectionOpen = (
	group: NavGroup,
	toggled: Record<string, boolean>,
	pathname: string,
): boolean => {
	const chosen = toggled[group.id];
	if (chosen !== undefined) return chosen;
	if (group.id === DEFAULT_OPEN_SECTION) return true;
	return group.items.some((item) => isNavActive(pathname, item.to));
};

// Set when the reference is hosted on the UI's own origin, where both apps share the pairing through
// sessionStorage; it then opens in the same tab and carries no fragment.
const SAME_ORIGIN_REFERENCE_URL =
	import.meta.env.VITE_STUDIO_REFERENCE_URL === ""
		? undefined
		: import.meta.env.VITE_STUDIO_REFERENCE_URL;

// The in-browser demo has no connector to re-read or re-pair, and forgetting its pairing strands the visitor.
const CONNECTOR_CONTROLS = import.meta.env.VITE_STUDIO_DEMO !== "1";

/** Drives the icon from the whole row's hover and focus, since the icon's own hover fires only on the 15px glyph. */
const NavRow = ({
	item,
	externalHref,
	pathname,
	onActivate,
}: {
	item: NavItem;
	externalHref: string | undefined;
	pathname: string;
	onActivate: () => void;
}) => {
	const icon = useRef<NavIconHandle>(null);
	const Icon = item.icon;
	const to = item.to;
	const disabled = to === undefined && externalHref === undefined;
	// The Link's own match misses `alsoOwns` paths, so current-page state uses the active check.
	const active = isNavActive(pathname, to);

	// A row that cannot be opened must not animate, since motion signals that it responds.
	const play = () => {
		if (!disabled) icon.current?.startAnimation();
	};
	const stop = () => {
		icon.current?.stopAnimation();
	};

	// Real links keep Cmd/Ctrl and middle-click new tabs; a row with nowhere to go stays a disabled button.
	let link: ReactElement | undefined;
	if (externalHref !== undefined) {
		link =
			SAME_ORIGIN_REFERENCE_URL === undefined ? (
				<a href={externalHref} target="_blank" rel="noopener noreferrer" />
			) : (
				<a href={externalHref} />
			);
	} else if (to !== undefined) {
		// The Link sets aria-current itself on a prefix match, which would mark Tables current on the SQL console too.
		link = <Link to={to} activeOptions={{ exact: true }} />;
	}

	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={active}
				aria-current={active ? "page" : undefined}
				render={link}
				disabled={disabled}
				title={
					disabled ? `${item.label} lands in phase ${item.phase}` : externalHref
				}
				onMouseEnter={play}
				onMouseLeave={stop}
				onFocus={play}
				onBlur={stop}
				onClick={onActivate}
			>
				<Icon
					ref={icon}
					size={15}
					aria-hidden="true"
					className="studio-nav__icon"
				/>
				<span className="studio-nav__label">{item.label}</span>
				{/* Trailing, because it qualifies the destination rather than labelling it. */}
				{item.external === true ? (
					<ArrowUpRight
						size={12}
						aria-hidden="true"
						className="studio-nav__external"
					/>
				) : null}
				{/* No phase chip: the quiet row already says "not yet", and the title names the phase. */}
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
};

export const RootLayout = () => {
	const { session, unpair } = useSession();
	const { theme, toggleTheme, selectTheme } = useTheme();

	if (session === null) {
		return (
			<BareFrame theme={theme} onToggleTheme={toggleTheme}>
				<NotPairedState />
			</BareFrame>
		);
	}

	return (
		<ConnectedShell
			session={session}
			onUnpair={unpair}
			theme={theme}
			onToggleTheme={toggleTheme}
			onSelectTheme={selectTheme}
		/>
	);
};

/** Focuses the frame directly rather than following the fragment, because the fragment carries pairing. */
const SkipLink = () => (
	<a
		href="#main"
		className={buttonVariants({
			variant: "outline",
			className: "studio-skip-link",
		})}
		onClick={(event) => {
			event.preventDefault();
			document.getElementById("main")?.focus();
		}}
	>
		Skip to content
	</a>
);

const BareFrame = ({
	children,
	theme,
	onToggleTheme,
}: {
	children: ReactNode;
	theme: "light" | "dark";
	onToggleTheme: () => void;
}) => (
	<div className="studio-bare">
		<SkipLink />
		<header className="studio-bare__header">
			<span className="studio-brand">Senly Studio</span>
			<ThemeButton theme={theme} onToggle={onToggleTheme} />
		</header>
		<main id="main" tabIndex={-1} className="studio-bare__main">
			{children}
		</main>
		<Toaster />
	</div>
);

const ThemeButton = ({
	theme,
	onToggle,
}: {
	theme: "light" | "dark";
	onToggle: () => void;
}) => (
	<Button
		variant="ghost"
		size="icon-sm"
		onClick={onToggle}
		aria-label={
			theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
		}
	>
		{theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
	</Button>
);

/** Every setting gets a description so the menu reads without a manual. */
const SettingRow = ({
	label,
	description,
	control,
}: {
	label: string;
	description?: string;
	control: ReactNode;
}) => (
	<div className="studio-setting">
		<span className="studio-setting__text">
			<span className="studio-setting__label">{label}</span>
			{description === undefined ? null : (
				<span className="studio-setting__description">{description}</span>
			)}
		</span>
		{control}
	</div>
);

/** The whole row is the hit target, not just the chevron, and it omits the value the opened surface shows. */
const SettingLinkRow = ({
	label,
	description,
	onOpen,
}: {
	label: string;
	description?: string;
	onOpen: () => void;
}) => (
	<button
		type="button"
		className="studio-setting studio-setting--link"
		onClick={onOpen}
	>
		<span className="studio-setting__text">
			<span className="studio-setting__label">{label}</span>
			{description === undefined ? null : (
				<span className="studio-setting__description">{description}</span>
			)}
		</span>
		<ChevronRight
			size={14}
			aria-hidden="true"
			className="studio-setting__chevron"
		/>
	</button>
);

/** Appearance opens the personalization dialog rather than toggling, so themes can be previewed. */
const SettingsMenu = ({
	gearRef,
	handshake,
	onOpenPersonalization,
	onOpenReport,
	onRefresh,
	onUnpair,
}: {
	handshake: Handshake;
	onOpenPersonalization: () => void;
	onOpenReport: () => void;
	onRefresh: () => void;
	onUnpair: () => void;
	gearRef: RefObject<HTMLButtonElement | null>;
}) => {
	// A row that opens a dialog closes the menu first, or the menu sits over the dialog.
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				ref={gearRef}
				render={
					<Button variant="ghost" size="icon-sm" aria-label="Settings">
						<Settings size={15} aria-hidden="true" />
					</Button>
				}
			/>
			<PopoverContent align="start" side="top" className="studio-settings">
				<PopoverTitle>Settings</PopoverTitle>

				<SettingLinkRow
					label="Appearance"
					description="Switch between light and dark"
					onOpen={() => {
						setOpen(false);
						onOpenPersonalization();
					}}
				/>
				<SettingLinkRow
					label="Report an issue"
					description="Opens a draft on GitHub"
					onOpen={() => {
						setOpen(false);
						onOpenReport();
					}}
				/>

				<Separator />

				{/* Only the API version shows here; the other facts live in the header, the banner and bug reports. */}
				<dl className="studio-settings__facts">
					<div>
						<dt>API version</dt>
						<dd>{handshake.apiVersion}</dd>
					</div>
				</dl>

				{CONNECTOR_CONTROLS ? (
					<>
						<Separator />

						<SettingRow
							label="Connection status"
							description="Re-read the connector handshake"
							control={
								<Button variant="outline" size="xs" onClick={onRefresh}>
									Refresh
								</Button>
							}
						/>
						<SettingRow
							label="Pairing"
							description="Drop this token and disconnect"
							control={
								<Button
									variant="outline"
									size="xs"
									onClick={() => {
										setOpen(false);
										onUnpair();
									}}
								>
									Forget
								</Button>
							}
						/>
					</>
				) : null}
			</PopoverContent>
		</Popover>
	);
};

const ConnectedShell = ({
	session,
	onUnpair,
	theme,
	onToggleTheme,
	onSelectTheme,
}: {
	session: StudioSession;
	onUnpair: () => void;
	theme: "light" | "dark";
	onToggleTheme: () => void;
	onSelectTheme: (next: Theme) => void;
}) => {
	const {
		data: handshake,
		error,
		isPending,
		refetch,
	} = useHandshake(session.client);
	const testClocksOn = useTestClocksEnabled(
		createDomainClient(session.client, session.pairing),
		handshake !== undefined,
	);
	// Hidden only on a definite "no queues", so a slow or failed probe never takes the page away.
	const jobsOn = useJobsAvailable() !== false;
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [personalizationOpen, setPersonalizationOpen] = useState(false);
	const [reportOpen, setReportOpen] = useState(false);
	const [confirmingUnpair, setConfirmingUnpair] = useState(false);
	// Only sections the reader clicked land here; the rest use the default in `isSectionOpen`.
	const [sections, setSections] = useState<Record<string, boolean>>({});
	// Rail and drawer state are separate, so collapsing the desktop rail never empties the phone drawer.
	const compact = useSyncExternalStore(
		subscribeCompact,
		() => window.matchMedia(COMPACT_QUERY).matches,
		() => false,
	);
	const [railOpen, setRailOpen] = usePersistedFlag(RAIL_OPEN_KEY, true);
	const [drawerOpen, setDrawerOpen] = useState(false);
	useEffect(() => {
		if (!compact) setDrawerOpen(false);
	}, [compact]);
	const navigate = useNavigate();
	const router = useRouter();
	const location = useLocation();
	const mainRef = useRef<HTMLElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const gearRef = useRef<HTMLButtonElement>(null);
	// `dialog` skips the trigger on close, since handing focus back would pull it out of the dialog that took it.
	const drawerExit = useRef<"main" | "dialog" | null>(null);
	// Base UI's own return would swap a focused `main` for its first tabbable, the page's search box.
	const unpairReturn = useRef<HTMLElement | "settings" | null>(null);
	const firstPath = useRef(true);

	// A layout effect runs before passive ones, so a detail page's own title always lands after this one.
	useLayoutEffect(() => {
		document.title = pageTitle(location.pathname, {
			notFound: isUnmatched(router, location.pathname),
		});
	}, [location.pathname, router]);

	// After the first load, focus moves to the new view, unless a route opened its own dialog
	// or the change came from a route-backed tab, whose arrow-key row keeps focus.
	useEffect(() => {
		if (firstPath.current) {
			firstPath.current = false;
			return;
		}
		const frame = requestAnimationFrame(() => {
			const active = document.activeElement;
			if (active?.closest('[role="dialog"]:not(.studio-drawer)')) return;
			if (active?.closest('[role="tab"]')) return;
			const main = mainRef.current;
			const landing =
				main?.querySelector<HTMLElement>("[data-landing]") ?? main;
			landing?.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [location.pathname]);

	// The reference app pairs via the fragment like the shell, using the connector address, never the dev proxy.
	const referenceHref =
		SAME_ORIGIN_REFERENCE_URL ??
		`${session.client.target}/reference/#token=${session.pairing.token}&port=${session.pairing.port}`;

	const actions = useMemo<StudioAction[]>(() => {
		const list: StudioAction[] = [
			{
				id: "palette.open",
				label: "Open command palette",
				group: "Studio",
				hotkey: PALETTE_HOTKEY,
				keywords: ["command", "search"],
				run: () => {
					// Palette actions would stack a second sheet or skip the page's discard prompt.
					if (!isModalOpen()) setPaletteOpen(true);
				},
			},
			{
				id: "theme.toggle",
				label:
					theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
				group: "Studio",
				hotkey: THEME_HOTKEY,
				keywords: ["dark", "light", "appearance"],
				run: onToggleTheme,
			},
		];

		if (CONNECTOR_CONTROLS) {
			list.push(
				{
					id: "connector.refresh",
					label: "Refresh connector status",
					group: "Studio",
					keywords: ["reload", "handshake"],
					run: () => {
						void refetch();
					},
				},
				{
					id: "connector.unpair",
					label: "Forget pairing…",
					group: "Studio",
					keywords: ["token", "re-pair", "sign out"],
					run: () => {
						const focused = document.activeElement;
						unpairReturn.current =
							focused instanceof HTMLElement && focused !== document.body
								? focused
								: null;
						setConfirmingUnpair(true);
					},
				},
			);
		}

		for (const item of routableNavItems()) {
			if (item.id === "test-clocks" && !testClocksOn) continue;
			if (item.id === "jobs" && !jobsOn) continue;
			const { to, goKey } = item;
			if (to === undefined) continue;
			list.push({
				id: `nav.${item.id}`,
				label: `Go to ${item.label}`,
				group: "Navigation",
				sequence: goKey === undefined ? undefined : ["G", goKey],
				run: () => {
					void navigate({ to });
				},
			});
		}
		return list;
	}, [theme, onToggleTheme, refetch, navigate, testClocksOn, jobsOn]);

	useRegisterActions(actions);

	if (handshake === undefined) {
		return (
			<BareFrame theme={theme} onToggleTheme={onToggleTheme}>
				{isPending ? (
					<ConnectorLoading />
				) : (
					<ConnectorErrorState
						error={error ?? new Error("The connector did not answer.")}
						baseUrl={session.client.target}
						onRetry={() => {
							void refetch();
						}}
						onUnpair={onUnpair}
					/>
				)}
			</BareFrame>
		);
	}

	// One set of rail parts, docked on wide screens and in a drawer on narrow ones.
	const railParts = (
		<>
			<SidebarHeader className="studio-sidebar__header">
				{/* The instance is what the reader is looking at, so the product name sits second and quiet. */}
				<span className="studio-sidebar__app" title={handshake.appName}>
					{handshake.appName}
				</span>
				<span className="studio-sidebar__product">Senly Studio</span>
			</SidebarHeader>
			<SidebarContent>
				{NAV_GROUPS.map((group) => {
					const rows = (
						<SidebarMenu>
							{group.items
								.filter(
									(item) =>
										(item.id !== "test-clocks" || testClocksOn) &&
										(item.id !== "jobs" || jobsOn),
								)
								.map((item) => (
									<NavRow
										key={item.id}
										item={item}
										// External items need this run's pairing fragment, so the href is built here.
										externalHref={
											item.external === true ? referenceHref : undefined
										}
										pathname={location.pathname}
										onActivate={() => {
											if (compact && item.to !== undefined) {
												drawerExit.current = "main";
											}
											setDrawerOpen(false);
										}}
									/>
								))}
						</SidebarMenu>
					);

					// A group without a heading holds top-level rows, so they sit flush and cannot collapse.
					if (group.label === undefined) {
						return (
							<SidebarGroup key={group.id} className="studio-nav-group--top">
								{rows}
							</SidebarGroup>
						);
					}

					return (
						<SidebarGroup key={group.id} className="studio-nav-group">
							<Collapsible
								open={isSectionOpen(group, sections, location.pathname)}
								onOpenChange={(next: boolean) => {
									setSections((previous) => ({
										...previous,
										[group.id]: next,
									}));
								}}
							>
								{/* Base UI gives the label div the button role, focus and Enter/Space, so the keyboard keeps it. */}
								<CollapsibleTrigger
									nativeButton={false}
									render={<SidebarGroupLabel />}
									className="studio-nav__section"
								>
									{group.label}
									{/* The disclosure arrow is the control, so it survives the no-icons rule. */}
									<ChevronDown
										size={13}
										aria-hidden="true"
										className="studio-nav__disclosure"
									/>
								</CollapsibleTrigger>
								<CollapsibleContent>{rows}</CollapsibleContent>
							</Collapsible>
						</SidebarGroup>
					);
				})}
			</SidebarContent>
			<SidebarFooter className="studio-sidebar__footer">
				<SettingsMenu
					gearRef={gearRef}
					handshake={handshake}
					// The drawer closes first, or it would sit undimmed above the dialog's backdrop.
					onOpenPersonalization={() => {
						if (compact) drawerExit.current = "dialog";
						setDrawerOpen(false);
						setPersonalizationOpen(true);
					}}
					onOpenReport={() => {
						if (compact) drawerExit.current = "dialog";
						setDrawerOpen(false);
						setReportOpen(true);
					}}
					onRefresh={() => {
						void refetch();
					}}
					onUnpair={() => {
						if (compact) drawerExit.current = "dialog";
						unpairReturn.current = "settings";
						setDrawerOpen(false);
						setConfirmingUnpair(true);
					}}
				/>
			</SidebarFooter>
		</>
	);

	return (
		<ConnectionContext.Provider value={{ client: session.client, handshake }}>
			<SkipLink />
			{/* On a narrow screen the header trigger drives the drawer, so the provider gets the drawer's state. */}
			<SidebarProvider
				open={compact ? drawerOpen : railOpen}
				onOpenChange={compact ? setDrawerOpen : setRailOpen}
			>
				{compact ? (
					<Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
						<SheetContent
							side="left"
							className="studio-sidebar studio-drawer"
							finalFocus={() => {
								const exit = drawerExit.current;
								drawerExit.current = null;
								if (exit === null) return true;
								// Base UI would focus the frame's first tabbable, so focus the frame here instead.
								if (exit === "main")
									mainRef.current?.focus({ preventScroll: true });
								return false;
							}}
						>
							<SheetTitle className="studio-visually-hidden">
								Navigation
							</SheetTitle>
							{railParts}
						</SheetContent>
					</Sheet>
				) : (
					<Sidebar className="studio-sidebar">{railParts}</Sidebar>
				)}
				<SidebarInset className="studio-main">
					<EnvironmentBanner handshake={handshake} />
					<header className="studio-header">
						<SidebarTrigger
							ref={triggerRef}
							aria-expanded={compact ? drawerOpen : railOpen}
						/>
						<Button variant="outline" onClick={() => setPaletteOpen(true)}>
							<Search size={14} aria-hidden="true" data-icon="inline-start" />
							<span>Search actions</span>
							<Kbd className="studio-shortcut">
								{formatForDisplay(PALETTE_HOTKEY)}
							</Kbd>
						</Button>
					</header>
					<main
						id="main"
						ref={mainRef}
						tabIndex={-1}
						className="studio-content"
					>
						<Outlet />
					</main>
				</SidebarInset>
			</SidebarProvider>
			{/* Mounted beside the rail, since the phone drawer that opens these closes as they open. */}
			<PersonalizationDialog
				open={personalizationOpen}
				onOpenChange={setPersonalizationOpen}
				theme={theme}
				onSelectTheme={onSelectTheme}
				finalFocus={compact ? triggerRef : gearRef}
			/>
			<ReportIssueDialog
				open={reportOpen}
				onOpenChange={setReportOpen}
				handshake={handshake}
				target={session.client.target}
				finalFocus={compact ? triggerRef : gearRef}
			/>
			<ForgetPairingDialog
				open={confirmingUnpair}
				onOpenChange={setConfirmingUnpair}
				onConfirm={onUnpair}
				finalFocus={() => {
					const target =
						unpairReturn.current === "settings"
							? compact
								? triggerRef.current
								: gearRef.current
							: unpairReturn.current;
					unpairReturn.current = null;
					if (target?.isConnected !== true) return true;
					target.focus({ preventScroll: true });
					return false;
				}}
			/>
			<CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
			<ActionHotkeys />
			<Toaster />
		</ConnectionContext.Provider>
	);
};

/**
 * A persistent bar, not a badge: a mislabelled environment is how someone
 * edits production believing it is local.
 */
const EnvironmentBanner = ({ handshake }: { handshake: Handshake }) => {
	const text = connectionBanner(handshake);
	if (text === null) return null;
	return (
		<div
			className="studio-env-banner"
			data-environment={handshake.environment}
			role="status"
		>
			{text}
		</div>
	);
};
