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
import { RAIL_OPEN_KEY, usePersistedFlag } from "../lib/persisted-flag";
import { useHandshake } from "../lib/queries";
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

/**
 * Below this width the rail stops being a column beside the page and becomes
 * a drawer over it: a 256px rail on a phone leaves the page a sliver. The
 * value is the one `studio.css` uses for the same switch (48rem, 768px), so
 * the markup and the layout change on the same pixel.
 */
const COMPACT_QUERY = "(max-width: 47.99rem)";

const subscribeCompact = (onChange: () => void): (() => void) => {
	const query = window.matchMedia(COMPACT_QUERY);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
};

/**
 * Exactly one row is active: `activeNavTo` picks the longest destination the
 * path is inside, so `/database/<table>` keeps Tables lit while
 * `/database/console` lights SQL alone rather than both.
 */
const isNavActive = (pathname: string, to: string | undefined): boolean =>
	to !== undefined && activeNavTo(pathname) === to;

/**
 * The API section holds the surfaces a reader came for, so it is open on
 * arrival; the rest stay folded until asked for, and a section is also open
 * by default while you are standing inside it, so arriving at a database
 * route does not hide the row you are on.
 *
 * Those are defaults, not rules: a section the reader has clicked keeps the
 * state they chose. Forcing one open because it holds the current route
 * makes its own control do nothing, which reads as broken.
 */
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

/**
 * One nav row. It exists as its own component so each row can hold the ref
 * its icon needs: the lucide-animated components animate on their *own*
 * hover by default, which would only fire on the 15px glyph. Driving the
 * handle from the row means the gesture plays wherever the pointer enters,
 * and focus plays it too, so the keyboard sees the same affordance.
 */
const NavRow = ({
	item,
	externalHref,
	pathname,
	onActivate,
}: {
	item: NavItem;
	externalHref: string | undefined;
	pathname: string;
	/** Runs after either kind of row is followed; the drawer closes on it. */
	onActivate: () => void;
}) => {
	const icon = useRef<NavIconHandle>(null);
	const Icon = item.icon;
	const to = item.to;
	const disabled = to === undefined && externalHref === undefined;
	// The Link's own match misses a nav item's `alsoOwns` paths, so the row's
	// current-page state comes from the same check as its active styling.
	const active = isNavActive(pathname, to);

	// A row that cannot be opened must not move under the pointer: motion is
	// the strongest "this responds to you" signal in the rail.
	const play = () => {
		if (!disabled) icon.current?.startAnimation();
	};
	const stop = () => {
		icon.current?.stopAnimation();
	};

	// Rows that go somewhere are real links — a new tab from Cmd/Ctrl or the
	// middle button works — and a row that goes nowhere yet stays a disabled
	// button, the one element that can say so.
	let link: ReactElement | undefined;
	if (externalHref !== undefined) {
		link = <a href={externalHref} target="_blank" rel="noopener noreferrer" />;
	} else if (to !== undefined) {
		link = <Link to={to} />;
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
				{/* Trailing, after the label, because it qualifies the destination
				    rather than labelling it. */}
				{item.external === true ? (
					<ArrowUpRight
						size={12}
						aria-hidden="true"
						className="studio-nav__external"
					/>
				) : null}
				{/* A phase chip on sixteen rows is noise. The row being quiet
				    already says "not yet"; the title says which phase builds it. */}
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

/**
 * The first stop for the keyboard: past the chrome, straight to the page.
 * Hidden until focused. It focuses the frame itself rather than following
 * the fragment: the fragment is where pairing lives.
 */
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

/** Chrome for the states where there is no connector identity to show yet. */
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

/**
 * One line of settings: what it is, what it does to you, and its control.
 *
 * Drizzle Studio's menu is built from exactly this — a 14/12 pair on the
 * left and the control hard right — and the description is the part that
 * makes the menu readable without a manual, so a row that needs one gets
 * one rather than relying on the label to carry the caveat.
 */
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

/**
 * A row that opens another surface. The chevron is the whole affordance, so
 * the row itself is the hit target rather than a 20px glyph at its edge —
 * and it says nothing about the current value, because the surface it opens
 * shows that better than a word on the right could.
 */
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

/**
 * Studio's configuration lives behind one gear at the bottom of the nav, the
 * way Drizzle Studio does it — the top bar stays for the work, not the
 * chrome.
 *
 * Appearance opens the personalization dialog rather than flipping in place:
 * a theme is a choice between named options, and their previews are what
 * make it one.
 */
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
	/** The dialogs this menu opens hand focus back here when they close. */
	gearRef: RefObject<HTMLButtonElement | null>;
}) => {
	// A row that opens a dialog closes the menu first: left open, the menu
	// sits over the dialog it just opened.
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

				{/* The instance is the sidebar's own header, the environment and a
			    read-only connector have the banner, and the connector address
			    and its version numbers ride on a bug report. What is left is
			    the one version a reader quotes: the API contract they build
			    against. */}
				<dl className="studio-settings__facts">
					<div>
						<dt>API version</dt>
						<dd>{handshake.apiVersion}</dd>
					</div>
				</dl>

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
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [personalizationOpen, setPersonalizationOpen] = useState(false);
	const [reportOpen, setReportOpen] = useState(false);
	const [confirmingUnpair, setConfirmingUnpair] = useState(false);
	// Only sections the reader has actually clicked land here; everything
	// else falls back to the default in `isSectionOpen`.
	const [sections, setSections] = useState<Record<string, boolean>>({});
	// The rail's open state and the drawer's are separate: collapsing the
	// docked rail on a desktop must not leave the phone drawer empty, and a
	// drawer left open must not pop back when the window narrows again.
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
	// Where the closing drawer sends focus when it is not simply dismissed:
	// `main` after a row is followed, so focus lands on the page it opened;
	// `dialog` when a settings row opens a dialog, which takes focus itself —
	// handing it back to the header's trigger would pull it out of that dialog.
	const drawerExit = useRef<"main" | "dialog" | null>(null);
	// Where the forget confirm sends focus on close. From settings, the row
	// that opened it is gone, so the gear (the header trigger on a phone)
	// takes it like the other settings dialogs. From the palette, the element
	// the palette handed focus back to: Base UI's own return would swap a
	// focused `main` for its first tabbable, the page's search box.
	const unpairReturn = useRef<HTMLElement | "settings" | null>(null);
	const firstPath = useRef(true);

	// A route change names the tab before any page effect runs: layout effects
	// all run before passive ones, so a detail page's own title (set in a
	// passive effect once its record loads) always lands after this one.
	useLayoutEffect(() => {
		document.title = pageTitle(location.pathname, {
			notFound: isUnmatched(router, location.pathname),
		});
	}, [location.pathname, router]);

	// After the first load, focus moves to the new view so a keyboard or
	// screen reader lands on it: the view's `[data-landing]` heading when it
	// has rendered one, otherwise `<main>` (a detail page hands focus on to its
	// heading when that arrives later). A route that opened its own dialog (a
	// detail sheet) keeps the focus that dialog took.
	useEffect(() => {
		if (firstPath.current) {
			firstPath.current = false;
			return;
		}
		const frame = requestAnimationFrame(() => {
			const active = document.activeElement;
			if (active?.closest('[role="dialog"]:not(.studio-drawer)')) return;
			const main = mainRef.current;
			const landing =
				main?.querySelector<HTMLElement>("[data-landing]") ?? main;
			landing?.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [location.pathname]);

	// The reference is a separate app the connector hosts, so it pairs the
	// same way the shell did: token in the fragment, which it strips on
	// arrival. Built from the connector's own address, never the dev proxy.
	const referenceHref = `${session.client.target}/reference/#token=${session.pairing.token}&port=${session.pairing.port}`;

	const actions = useMemo<StudioAction[]>(() => {
		const list: StudioAction[] = [
			{
				id: "palette.open",
				label: "Open command palette",
				group: "Studio",
				hotkey: PALETTE_HOTKEY,
				keywords: ["command", "search"],
				run: () => {
					// Palette actions act on the page behind a modal: they would
					// stack a second sheet or navigate past its discard prompt.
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
		];

		for (const item of routableNavItems()) {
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
	}, [theme, onToggleTheme, refetch, navigate]);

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

	// One set of rail parts, placed in the docked column on wide screens and
	// in a drawer over the page on narrow ones.
	const railParts = (
		<>
			<SidebarHeader className="studio-sidebar__header">
				{/* The instance is what the reader is looking at; the product
				    name is context for it, so it sits second and quiet. */}
				<span className="studio-sidebar__app" title={handshake.appName}>
					{handshake.appName}
				</span>
				<span className="studio-sidebar__product">Senly Studio</span>
			</SidebarHeader>
			<SidebarContent>
				{NAV_GROUPS.map((group) => {
					const rows = (
						<SidebarMenu>
							{group.items.map((item) => (
								<NavRow
									key={item.id}
									item={item}
									// External items live on the connector, not in this
									// router: they need the run's pairing fragment, so
									// the href is built here, not declared in the model.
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

					// A group without a heading holds top-level destinations, not
					// the contents of a section: they sit flush with the headings
					// instead of indented under one that is not there, and there is
					// nothing to collapse them into.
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
								{/* The heading is the library's group label, made the
								    disclosure control: Base UI gives the div the button
								    role, focus, and Enter/Space, so the keyboard keeps
								    it. */}
								<CollapsibleTrigger
									nativeButton={false}
									render={<SidebarGroupLabel />}
									className="studio-nav__section"
								>
									{group.label}
									{/* A disclosure arrow is an affordance, not decoration:
									    it is the control, so it survives the no-icons rule
									    the same way the reference's arrow does. */}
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
					// The drawer steps aside for the dialog: left up, it would sit
					// undimmed above the dialog's backdrop.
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
			{/* On a narrow screen the header's trigger drives the drawer, so the
			    provider hands it the drawer's state instead of the rail's. */}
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
								// Handing Base UI the frame makes it focus the frame's
								// first tabbable (a page's search box), not the frame.
								// Focus it here and tell the sheet to leave focus alone.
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
							<Kbd>{formatForDisplay(PALETTE_HOTKEY)}</Kbd>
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
			{/* Mounted beside the shell, not inside the rail: the drawer that
			    opens them on a phone closes as they open. Focus goes back to
			    whichever of the gear or the header trigger is still on screen. */}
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
