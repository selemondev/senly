import { Button, buttonVariants } from "@senly/ui/react/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@senly/ui/react/collapsible";
import { Kbd } from "@senly/ui/react/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/react/popover";
import { Separator } from "@senly/ui/react/separator";
import { Sheet, SheetContent, SheetTitle } from "@senly/ui/react/sheet";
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
} from "@senly/ui/react/sidebar";
import { toast, Toaster } from "@senly/ui/react/toast";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import type { RawHotkeyChord } from "@tanstack/react-hotkeys";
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
import { AnimatePresence, motion } from "motion/react";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";

import { SenlyLogoMark } from "../icons/senly-logo";
import type { Handshake } from "../lib/connector";
import { createDomainClient } from "../lib/domain-client";
import { explainDomainError, toastDomainError } from "../lib/domain-errors";
import { useJobsAvailable } from "../lib/jobs-queries";
import { usesCloudflareAccess, signOut } from "../lib/pairing";
import { RAIL_OPEN_KEY, usePersistedFlag } from "../lib/persisted-flag";
import { useHandshake, useTestClocksEnabled } from "../lib/queries";
import { useTheme } from "../lib/theme";
import type { ThemePreference } from "../lib/theme";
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
	ConnectionLostBanner,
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
import { PaymentProvidersDialog } from "./payment-providers";
import { PersonalizationDialog } from "./personalization";
import { ReportIssueDialog } from "./report-issue";
import { useSession } from "./session";
import type { StudioSession } from "./session";
import { useConnection } from "./use-connection";
import { shownCheck, useConnectionCheck } from "./use-connection-check";
import type { ConnectionCheck } from "./use-connection-check";

const PALETTE_HOTKEY: RawHotkeyChord = { key: "K", mod: true };
const THEME_HOTKEY: RawHotkeyChord = { key: "L", mod: true, shift: true };

const COMPACT_QUERY = "(max-width: 47.99rem)";

const subscribeCompact = (onChange: () => void): (() => void) => {
	const query = window.matchMedia(COMPACT_QUERY);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
};

const isNavActive = (pathname: string, to: string | undefined): boolean =>
	to !== undefined && activeNavTo(pathname) === to;

const DEFAULT_OPEN_SECTION = "billing";

const activeGroupId = (pathname: string): string | undefined =>
	NAV_GROUPS.find(
		(group) =>
			group.label !== undefined &&
			group.items.some((item) => isNavActive(pathname, item.to)),
	)?.id;

const isSectionOpen = (
	group: NavGroup,
	toggled: Record<string, boolean>,
	pathname: string,
): boolean => {
	const chosen = toggled[group.id];
	if (chosen !== undefined) return chosen;
	return (activeGroupId(pathname) ?? DEFAULT_OPEN_SECTION) === group.id;
};

const SAME_ORIGIN_REFERENCE_URL =
	import.meta.env.VITE_STUDIO_REFERENCE_URL === ""
		? undefined
		: import.meta.env.VITE_STUDIO_REFERENCE_URL;

const CONNECTOR_CONTROLS = import.meta.env.VITE_STUDIO_DEMO !== "1";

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
	const row = useRef<HTMLElement>(null);
	const Icon = item.icon;
	const to = item.to;
	const disabled = to === undefined && externalHref === undefined;
	const active = isNavActive(pathname, to);

	useEffect(() => {
		if (!active) return;
		const frame = requestAnimationFrame(() => {
			row.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	}, [active]);

	const play = () => {
		if (!disabled) icon.current?.startAnimation();
	};
	const stop = () => {
		icon.current?.stopAnimation();
	};

	let link: ReactElement | undefined;
	if (externalHref !== undefined) {
		link =
			SAME_ORIGIN_REFERENCE_URL === undefined ? (
				<a href={externalHref} target="_blank" rel="noopener noreferrer" />
			) : (
				<a href={externalHref} />
			);
	} else if (to !== undefined) {
		link = <Link to={to} activeOptions={{ exact: true }} />;
	}

	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				ref={row}
				isActive={active}
				aria-current={active ? "page" : undefined}
				tooltip={item.label}
				render={link}
				disabled={disabled}
				title={externalHref}
				onMouseEnter={play}
				onMouseLeave={stop}
				onFocus={play}
				onBlur={stop}
				onClick={onActivate}
			>
				<Icon ref={icon} aria-hidden="true" className="studio-nav__icon" />
				<span className="studio-nav__label">{item.label}</span>
				{item.external === true ? (
					<ArrowUpRight
						aria-hidden="true"
						data-icon="inline-end"
						className="studio-nav__external"
					/>
				) : null}
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
};

export const RootLayout = () => {
	const { session, unpair } = useSession();
	const { theme, preference, toggleTheme, selectTheme } = useTheme();

	return (
		<>
			{session === null ? (
				<BareFrame theme={theme} onToggleTheme={toggleTheme}>
					<NotPairedState />
				</BareFrame>
			) : (
				<ConnectedShell
					key={session.client.id}
					session={session}
					onUnpair={() => {
						flushSync(unpair);
						document.getElementById("main")?.focus();
					}}
					theme={theme}
					themePreference={preference}
					onToggleTheme={toggleTheme}
					onSelectTheme={selectTheme}
				/>
			)}
			<Toaster />
		</>
	);
};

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
			<span className="studio-brand">
				<SenlyLogoMark className="studio-sidebar__logo" />
				<span>Senly Studio</span>
			</span>
			<ThemeButton theme={theme} onToggle={onToggleTheme} />
		</header>
		<main id="main" tabIndex={-1} className="studio-bare__main">
			{children}
		</main>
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
		<AnimatePresence mode="popLayout" initial={false}>
			<motion.span
				key={theme}
				className="studio-swap-icon"
				initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
				animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
				exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
				transition={{ type: "spring", duration: 0.3, bounce: 0 }}
			>
				{theme === "dark" ? (
					<Sun aria-hidden="true" />
				) : (
					<Moon aria-hidden="true" />
				)}
			</motion.span>
		</AnimatePresence>
	</Button>
);

const SettingRow = ({
	label,
	description,
	live = false,
	control,
}: {
	label: string;
	description?: string;
	live?: boolean;
	control: ReactNode;
}) => (
	<div className="studio-setting">
		<span className="studio-setting__text">
			<span className="studio-setting__label">{label}</span>
			{description === undefined ? null : (
				<span
					className="studio-setting__description"
					role={live ? "status" : undefined}
				>
					{description}
				</span>
			)}
		</span>
		{control}
	</div>
);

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

const checkCopy = (check: ConnectionCheck | null): string => {
	if (check === null) return "Checks that the connector answers";
	const time = check.at.toLocaleTimeString();
	if (check.error === null) return `Connected · checked at ${time}`;
	const copy = explainDomainError(check.error);
	return `${copy.title} · checked at ${time}. ${copy.body}`;
};

const SettingsMenu = ({
	gearRef,
	handshake,
	status,
	onOpenProviders,
	onOpenPersonalization,
	onOpenReport,
	onCheckConnection,
	onUnpair,
}: {
	handshake: Handshake;
	status: ConnectionCheck | null;
	onOpenProviders: () => void;
	onOpenPersonalization: () => void;
	onOpenReport: () => void;
	onCheckConnection: () => Promise<Error | null>;
	onUnpair: () => void;
	gearRef: RefObject<HTMLButtonElement | null>;
}) => {
	const [open, setOpen] = useState(false);
	const { checking, lastCheck, check } = useConnectionCheck(onCheckConnection);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				ref={gearRef}
				render={
					<Button variant="ghost" size="icon" aria-label="Settings">
						<Settings aria-hidden="true" />
					</Button>
				}
			/>
			<PopoverContent align="start" side="top" className="studio-settings">
				<PopoverTitle>Settings</PopoverTitle>

				<SettingLinkRow
					label="Appearance"
					description="Light, dark or match your system"
					onOpen={() => {
						setOpen(false);
						onOpenPersonalization();
					}}
				/>
				<SettingLinkRow
					label="Payment providers"
					description="Activation, channels and payout limits"
					onOpen={() => {
						setOpen(false);
						onOpenProviders();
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
							description={checkCopy(shownCheck(lastCheck, status))}
							live
							control={
								<Button
									variant="outline"
									size="xs"
									pending={checking}
									onClick={() => {
										void check();
									}}
								>
									Check connection
								</Button>
							}
						/>
						<SettingRow
							label={usesCloudflareAccess() ? "Cloudflare Access" : "Pairing"}
							description={
								usesCloudflareAccess()
									? "Ends this Studio session"
									: "Disconnects Studio from this connector"
							}
							control={
								<Button
									variant="outline"
									size="xs"
									onClick={() => {
										setOpen(false);
										if (usesCloudflareAccess()) signOut();
										else onUnpair();
									}}
								>
									{usesCloudflareAccess() ? "Sign out" : "Forget pairing"}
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
	themePreference,
	onToggleTheme,
	onSelectTheme,
}: {
	session: StudioSession;
	onUnpair: () => void;
	theme: "light" | "dark";
	themePreference: ThemePreference;
	onToggleTheme: () => void;
	onSelectTheme: (next: ThemePreference) => void;
}) => {
	const handshakeQuery = useHandshake(session.client);
	const { refetch } = handshakeQuery;
	const connection = useConnection(handshakeQuery);
	const handshake = connection.handshake ?? undefined;
	const testClocksOn = useTestClocksEnabled(
		createDomainClient(session.client, session.pairing),
		handshake,
	);
	const jobsOn = useJobsAvailable() !== false;
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [providersOpen, setProvidersOpen] = useState(false);
	const [personalizationOpen, setPersonalizationOpen] = useState(false);
	const [reportOpen, setReportOpen] = useState(false);
	const [confirmingUnpair, setConfirmingUnpair] = useState(false);
	const [sections, setSections] = useState<Record<string, boolean>>({});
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
	const iconRail = !compact && !railOpen;
	const activeGroup = activeGroupId(location.pathname);
	useEffect(() => {
		if (activeGroup === undefined) return;
		setSections((previous) =>
			previous[activeGroup] === false
				? { ...previous, [activeGroup]: true }
				: previous,
		);
	}, [activeGroup, location.pathname]);
	const mainRef = useRef<HTMLElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const gearRef = useRef<HTMLButtonElement>(null);
	const drawerExit = useRef<"main" | "dialog" | null>(null);
	const unpairReturn = useRef<HTMLElement | "settings" | null>(null);
	const firstPath = useRef(true);

	const connected = handshake !== undefined;
	useLayoutEffect(() => {
		if (!connected) return;
		document.title = pageTitle(location.pathname, {
			notFound: isUnmatched(router, location.pathname),
		});
	}, [connected, location.pathname, router]);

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

	const referenceHref =
		session.pairing.port === null
			? "/reference/"
			: (SAME_ORIGIN_REFERENCE_URL ??
				(import.meta.env.DEV
					? `${session.client.target}/reference/#token=${session.pairing.token}&port=${session.pairing.port}`
					: `${window.location.origin}/reference/#token=${session.pairing.token}&port=${session.pairing.port}`));

	const requestUnpair = useCallback(() => {
		const focused = document.activeElement;
		unpairReturn.current =
			focused instanceof HTMLElement && focused !== document.body
				? focused
				: null;
		setConfirmingUnpair(true);
	}, []);

	const actions = useMemo<StudioAction[]>(() => {
		const list: StudioAction[] = [
			{
				id: "palette.open",
				label: "Open command palette",
				group: "Studio",
				hotkey: PALETTE_HOTKEY,
				keywords: ["command", "search"],
				run: () => {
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
					label: "Check connection",
					group: "Studio",
					keywords: ["refresh", "reload", "status"],
					run: () => {
						void refetch().then((result) => {
							if (result.error !== null) {
								toastDomainError(result.error);
								return;
							}
							toast.success({
								title: `Connected to ${result.data?.appName ?? "the connector"}`,
								description: session.client.target,
							});
						});
					},
				},
				{
					id: "connector.unpair",
					label: usesCloudflareAccess() ? "Sign out" : "Forget pairing…",
					group: "Studio",
					keywords: ["token", "re-pair", "sign out"],
					run: usesCloudflareAccess() ? signOut : requestUnpair,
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
	}, [
		theme,
		onToggleTheme,
		refetch,
		requestUnpair,
		session.client.target,
		navigate,
		testClocksOn,
		jobsOn,
	]);

	useRegisterActions(actions);

	const forgetPairing = (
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
	);

	if (handshake === undefined) {
		return (
			<>
				<BareFrame theme={theme} onToggleTheme={onToggleTheme}>
					{connection.error === null ? (
						<ConnectorLoading />
					) : (
						<ConnectorErrorState
							error={connection.error}
							baseUrl={session.client.target}
							onRetry={async () => {
								await refetch();
							}}
							onUnpair={requestUnpair}
						/>
					)}
				</BareFrame>
				{forgetPairing}
			</>
		);
	}

	const railParts = (
		<>
			<SidebarHeader className="studio-sidebar__header">
				<span className="studio-sidebar__brand">
					<SenlyLogoMark className="studio-sidebar__logo" />
					<span className="studio-sidebar__product">Senly Studio</span>
				</span>
			</SidebarHeader>
			<SidebarContent density="compact">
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

					if (group.label === undefined) {
						return (
							<SidebarGroup key={group.id} pinned={group.pinned}>
								{rows}
							</SidebarGroup>
						);
					}

					return (
						<SidebarGroup key={group.id}>
							<Collapsible
								open={
									iconRail || isSectionOpen(group, sections, location.pathname)
								}
								onOpenChange={(next: boolean) => {
									setSections((previous) => ({
										...previous,
										[group.id]: next,
									}));
								}}
							>
								<CollapsibleTrigger
									nativeButton={false}
									render={<SidebarGroupLabel />}
									className="studio-nav__section"
								>
									{group.label}
									<ChevronDown
										size={14}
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
					status={
						connection.at === null
							? null
							: { error: connection.error, at: new Date(connection.at) }
					}
					onOpenPersonalization={() => {
						if (compact) drawerExit.current = "dialog";
						setDrawerOpen(false);
						setPersonalizationOpen(true);
					}}
					onOpenProviders={() => {
						if (compact) drawerExit.current = "dialog";
						setDrawerOpen(false);
						setProvidersOpen(true);
					}}
					onOpenReport={() => {
						if (compact) drawerExit.current = "dialog";
						setDrawerOpen(false);
						setReportOpen(true);
					}}
					onCheckConnection={async () => (await refetch()).error}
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
					<Sidebar className="studio-sidebar" collapsible="icon">
						{railParts}
					</Sidebar>
				)}
				<SidebarInset className="studio-main">
					<EnvironmentBanner handshake={handshake} />
					{connection.state === "disconnected" && connection.error !== null ? (
						<ConnectionLostBanner
							error={connection.error}
							onRetry={async () => (await refetch()).error}
							onUnpair={requestUnpair}
						/>
					) : null}
					<header className="studio-header">
						<SidebarTrigger
							ref={triggerRef}
							aria-expanded={compact ? drawerOpen : railOpen}
						/>
						<Button variant="outline" onClick={() => setPaletteOpen(true)}>
							<Search aria-hidden="true" data-icon="inline-start" />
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
			<PersonalizationDialog
				open={personalizationOpen}
				onOpenChange={setPersonalizationOpen}
				preference={themePreference}
				onSelectTheme={onSelectTheme}
				finalFocus={compact ? triggerRef : gearRef}
			/>
			<PaymentProvidersDialog
				open={providersOpen}
				onOpenChange={setProvidersOpen}
				finalFocus={compact ? triggerRef : gearRef}
			/>
			<ReportIssueDialog
				open={reportOpen}
				onOpenChange={setReportOpen}
				handshake={handshake}
				target={session.client.target}
				finalFocus={compact ? triggerRef : gearRef}
			/>
			{forgetPairing}
			<CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
			<ActionHotkeys />
		</ConnectionContext.Provider>
	);
};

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
