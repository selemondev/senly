"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup as RadioChoice } from "@base-ui/react/radio-group";
import { Toast } from "@base-ui/react/toast";
import NumberFlow from "@number-flow/react";
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@senly/ui/card";
import { InputOTP } from "@senly/ui/input-otp";
import { Progress } from "@senly/ui/progress";
import { RadioGroup, RadioGroupItem } from "@senly/ui/radio-group";
import { Switch } from "@senly/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { toast, toastManager } from "@senly/ui/toast";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type CSSProperties,
} from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

import "./ui-showcase.css";

type PlanId = "starter" | "pro" | "team";
type Cycle = "monthly" | "yearly";
type Theme = "dark" | "light";
type AccentId = "orange" | "violet" | "teal" | "blue";
type Status = "draft" | "open" | "paid" | "past-due";

interface Invoice {
	number: number;
	plan: PlanId;
	seats: number;
	status: Status;
	date: string;
}

const PLANS: Record<PlanId, { name: string; seats: number; calls: number }> = {
	starter: { name: "Starter", seats: 3, calls: 10_000 },
	pro: { name: "Pro", seats: 10, calls: 50_000 },
	team: { name: "Team", seats: 25, calls: 250_000 },
};
const PLAN_IDS = Object.keys(PLANS) as PlanId[];

const USED = { seats: 8, calls: 38_140 };
const DEMO_CODE = "418207";
const FIRST_NEW_INVOICE = 419;

const INITIAL_INVOICES: Invoice[] = [
	{ number: 418, plan: "pro", seats: 8, status: "open", date: "Sep 3" },
	{ number: 417, plan: "pro", seats: 8, status: "paid", date: "Aug 3" },
	{ number: 416, plan: "pro", seats: 7, status: "past-due", date: "Jul 3" },
	{ number: 415, plan: "starter", seats: 3, status: "paid", date: "Jun 3" },
];

const STATUS_LABEL: Record<Status, string> = {
	draft: "Draft",
	open: "Open",
	paid: "Paid",
	"past-due": "Past due",
};

const ACCENTS: {
	id: AccentId;
	label: string;
	primary: string;
	hover: string;
	bright: string;
}[] = [
	{
		id: "orange",
		label: "Orange",
		primary: "#d14800",
		hover: "#bc4100",
		bright: "#ff6a1a",
	},
	{
		id: "violet",
		label: "Violet",
		primary: "#6d28d9",
		hover: "#5b21b6",
		bright: "#8b5cf6",
	},
	{
		id: "teal",
		label: "Teal",
		primary: "#0f766e",
		hover: "#115e59",
		bright: "#14b8a6",
	},
	{
		id: "blue",
		label: "Blue",
		primary: "#1d4ed8",
		hover: "#1e40af",
		bright: "#3b82f6",
	},
];

function accentVars(id: AccentId, theme: Theme): CSSProperties | undefined {
	if (id === "orange") return undefined;
	const accent = ACCENTS.find((item) => item.id === id);
	if (!accent) return undefined;
	return {
		"--senly-color-primary": accent.primary,
		"--senly-color-primary-hover": accent.hover,
		"--senly-color-primary-border":
			theme === "dark" ? accent.bright : accent.hover,
		"--senly-color-ring": theme === "dark" ? accent.bright : accent.primary,
		"--senly-color-brand": accent.bright,
	} as CSSProperties;
}

function invoiceId(number: number) {
	return `INV-${String(number).padStart(4, "0")}`;
}

export function UiShowcase() {
	const rootRef = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(rootRef);

	const [theme, setTheme] = useState<Theme>("dark");
	const [accent, setAccent] = useState<AccentId>("orange");
	const [switching, setSwitching] = useState(false);
	const [code, setCode] = useState("");
	const [cycle, setCycle] = useState<Cycle>("monthly");
	const [selected, setSelected] = useState<PlanId>("team");
	const [current, setCurrent] = useState<{ plan: PlanId; cycle: Cycle }>({
		plan: "pro",
		cycle: "monthly",
	});
	const [invoices, setInvoices] = useState(INITIAL_INVOICES);
	const [pressed, setPressed] = useState(false);
	const [autoRenew, setAutoRenew] = useState(true);
	const [demo, setDemo] = useState<"pending" | "done" | "stopped">("pending");

	const nextInvoice = useRef(FIRST_NEW_INVOICE);
	const timers = useRef(new Set<number>());
	const stepIndex = useRef(0);

	useEffect(() => {
		const pending = timers.current;
		return () => {
			for (const timer of pending) clearTimeout(timer);
		};
	}, []);

	const later = useCallback((ms: number, run: () => void) => {
		const timer = window.setTimeout(() => {
			timers.current.delete(timer);
			run();
		}, ms);
		timers.current.add(timer);
	}, []);

	const activate = useCallback(
		(plan: PlanId, nextCycle: Cycle, announce: boolean) => {
			const number = nextInvoice.current++;
			setCurrent({ plan, cycle: nextCycle });
			setInvoices((rows) =>
				[
					{
						number,
						plan,
						seats: USED.seats,
						status: (announce ? "open" : "paid") as Status,
						date: "Today",
					},
					...rows,
				].slice(0, INITIAL_INVOICES.length),
			);
			if (!announce) return;
			toast({
				title: `${PLANS[plan].name} is now active`,
				description: `${invoiceId(number)} · ${USED.seats} seats · billed ${nextCycle}`,
			});
			later(900, () =>
				setInvoices((rows) =>
					rows.map((row) =>
						row.number === number ? { ...row, status: "paid" } : row,
					),
				),
			);
		},
		[later],
	);

	const activateRef = useRef(activate);
	activateRef.current = activate;

	useEffect(() => {
		if (demo !== "pending" || !reduced) return;
		setCode(DEMO_CODE);
		setCycle("yearly");
		setSelected("team");
		activateRef.current("team", "yearly", false);
		setDemo("done");
	}, [demo, reduced]);

	useEffect(() => {
		if (demo !== "pending" || reduced || !active) return;
		const steps: [number, () => void][] = [
			...Array.from(
				DEMO_CODE,
				(_, index) =>
					[
						index === 0 ? 500 : 110,
						() => setCode(DEMO_CODE.slice(0, index + 1)),
					] as [number, () => void],
			),
			[700, () => setCycle("yearly")],
			[600, () => setSelected("team")],
			[700, () => setPressed(true)],
			[
				160,
				() => {
					setPressed(false);
					activateRef.current("team", "yearly", true);
				},
			],
		];
		let timer: number;
		const schedule = () => {
			const step = steps[stepIndex.current];
			if (!step) {
				setDemo("done");
				return;
			}
			timer = window.setTimeout(() => {
				step[1]();
				stepIndex.current += 1;
				schedule();
			}, step[0]);
		};
		schedule();
		return () => clearTimeout(timer);
	}, [active, reduced, demo]);

	const stopDemo = () => {
		if (demo !== "pending") return;
		setPressed(false);
		setDemo("stopped");
	};

	const changeTheme = (next: Theme) => {
		setTheme(next);
		if (reduced) return;
		setSwitching(true);
		later(320, () => setSwitching(false));
	};

	const planChanged = selected !== current.plan;
	const cycleChanged = cycle !== current.cycle;
	const buttonLabel = planChanged
		? `Switch to ${PLANS[selected].name}`
		: cycleChanged
			? `Switch to ${cycle} billing`
			: "Current plan";
	const limits = PLANS[current.plan];
	const verified = code.length === DEMO_CODE.length;

	return (
		<MotionConfig reducedMotion="user">
			<div
				ref={rootRef}
				data-senly-theme={theme}
				style={accentVars(accent, theme)}
				data-theme-switching={switching ? "" : undefined}
				className="ui-showcase relative isolate"
				onPointerDownCapture={stopDemo}
				onKeyDownCapture={stopDemo}
			>
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-[10%] -top-12 -z-10 h-56 rounded-full bg-(--senly-color-brand) opacity-[0.2] blur-3xl transition-colors duration-500"
				/>
				<div
					aria-hidden="true"
					className="pointer-events-none absolute -right-6 -bottom-10 -z-10 h-40 w-2/5 rounded-full bg-(--senly-color-brand) opacity-[0.1] blur-3xl transition-colors duration-500"
				/>
				<div className="overflow-hidden rounded-2xl border border-(--senly-color-border) bg-(--senly-color-background) text-(--senly-color-foreground) shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_32px_80px_-40px_rgb(0_0_0/0.6)]">
					<div className="flex h-13 items-center justify-between gap-2 border-b border-(--senly-color-border) px-2 sm:px-4">
						<div className="flex min-w-0 items-center gap-3 text-(--senly-color-muted-foreground)">
							<span
								aria-hidden="true"
								className="hidden shrink-0 items-center gap-1.5 sm:flex"
							>
								<span className="size-2.5 rounded-full bg-current opacity-30" />
								<span className="size-2.5 rounded-full bg-current opacity-30" />
								<span className="size-2.5 rounded-full bg-current opacity-30" />
							</span>
							<span className="hidden truncate font-mono text-xs md:inline">
								acme.app/billing
							</span>
						</div>
						<div className="flex items-center gap-1 sm:gap-3">
							<RadioChoice
								aria-label="Accent color"
								value={accent}
								onValueChange={(value) => setAccent(value as AccentId)}
								className="flex items-center"
							>
								{ACCENTS.map((item) => (
									<Radio.Root
										key={item.id}
										value={item.id}
										aria-label={item.label}
										className="group grid size-11 cursor-pointer place-items-center rounded-full outline-none"
									>
										<span
											className="size-5 rounded-full ring-1 ring-black/10 ring-inset transition-[box-shadow,transform] group-hover:scale-110 group-focus-visible:shadow-[0_0_0_2px_var(--senly-color-background),0_0_0_4px_var(--senly-color-ring)] group-data-checked:shadow-[0_0_0_2px_var(--senly-color-background),0_0_0_3.5px_var(--senly-color-foreground)]"
											style={{ backgroundColor: item.primary }}
										/>
									</Radio.Root>
								))}
							</RadioChoice>
							<span
								aria-hidden="true"
								className="h-5 w-px bg-(--senly-color-border)"
							/>
							<RadioChoice
								aria-label="Theme"
								value={theme}
								onValueChange={(value) => changeTheme(value as Theme)}
								className="flex items-center rounded-lg"
							>
								{(["light", "dark"] as const).map((value) => (
									<Radio.Root
										key={value}
										value={value}
										className="inline-flex h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-(--senly-color-muted-foreground) outline-none transition-colors hover:text-(--senly-color-foreground) focus-visible:outline-2 focus-visible:outline-(--senly-color-ring) data-checked:bg-(--senly-color-muted) data-checked:text-(--senly-color-foreground)"
									>
										{value === "light" ? <SunIcon /> : <MoonIcon />}
										<span className="max-sm:sr-only">
											{value === "light" ? "Light" : "Dark"}
										</span>
									</Radio.Root>
								))}
							</RadioChoice>
						</div>
					</div>

					<Toast.Provider toastManager={toastManager}>
						<div className="relative bg-[radial-gradient(var(--senly-color-border)_1px,transparent_1px)] bg-size-[18px_18px] p-2 sm:p-4 lg:p-5">
							<div className="grid gap-2 sm:gap-4 md:grid-cols-2 lg:grid-cols-[1.12fr_1fr_1fr]">
								<Card className="md:row-span-2">
									<CardHeader>
										<CardTitle>Upgrade your plan</CardTitle>
										<CardDescription>
											Pick what fits your team. Change it any time.
										</CardDescription>
									</CardHeader>
									<CardContent className="flex flex-1 flex-col gap-4">
										<Tabs
											value={cycle}
											onValueChange={(value) => setCycle(value as Cycle)}
										>
											<TabsList aria-label="Billing cycle">
												<TabsTrigger value="monthly">Monthly</TabsTrigger>
												<TabsTrigger value="yearly">Yearly</TabsTrigger>
											</TabsList>
											{(["monthly", "yearly"] as const).map((value) => (
												<TabsContent key={value} value={value}>
													<div className="mb-3 flex h-5 items-center gap-2 text-(--senly-color-muted-foreground)">
														{value === "monthly" ? (
															"Billed every month."
														) : (
															<>
																Billed once a year.
																<Badge className="ui-status ui-status--paid">
																	2 months free
																</Badge>
															</>
														)}
													</div>
													<RadioGroup
														aria-label="Plan"
														value={selected}
														onValueChange={(next) =>
															setSelected(next as PlanId)
														}
														className="ui-plan-list"
													>
														{PLAN_IDS.map((id) => (
															<label
																key={id}
																className={cn(
																	"flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-3 transition-colors",
																	selected === id
																		? "border-(--senly-color-primary-border) bg-[color-mix(in_srgb,var(--senly-color-primary)_8%,transparent)]"
																		: "border-(--senly-color-border) hover:bg-(--senly-color-muted)",
																)}
															>
																<RadioGroupItem value={id} />
																<span className="flex min-w-0 flex-1 flex-col">
																	<span className="flex items-center gap-2 font-medium">
																		{PLANS[id].name}
																		{current.plan === id ? (
																			<Badge variant="secondary">Current</Badge>
																		) : null}
																	</span>
																	<span className="text-(--senly-color-muted-foreground) tabular-nums">
																		{PLANS[id].seats} seats ·{" "}
																		{PLANS[id].calls / 1000}k API calls
																	</span>
																</span>
															</label>
														))}
													</RadioGroup>
												</TabsContent>
											))}
										</Tabs>
										<label className="mt-auto flex cursor-pointer items-center justify-between gap-3 border-t border-(--senly-color-border) pt-4">
											<span className="flex flex-col">
												<span className="font-medium">Auto-renew</span>
												<span className="text-(--senly-color-muted-foreground)">
													{autoRenew
														? "Renews at the end of each cycle."
														: "Ends at the end of this cycle."}
												</span>
											</span>
											<Switch
												checked={autoRenew}
												onCheckedChange={setAutoRenew}
											/>
										</label>
									</CardContent>
									<CardFooter>
										<motion.div
											className="w-full"
											animate={{ scale: pressed ? 0.97 : 1 }}
											transition={{
												type: "spring",
												stiffness: 600,
												damping: 30,
											}}
										>
											<Button
												className="ui-wide"
												disabled={!planChanged && !cycleChanged}
												variant={
													planChanged || cycleChanged ? "default" : "secondary"
												}
												onClick={() => activate(selected, cycle, true)}
											>
												{buttonLabel}
											</Button>
										</motion.div>
									</CardFooter>
								</Card>

								<Card>
									<CardHeader>
										<CardTitle>Usage</CardTitle>
										<CardDescription>This billing cycle</CardDescription>
										<CardAction>
											<Badge variant="outline">{limits.name}</Badge>
										</CardAction>
									</CardHeader>
									<CardContent className="flex flex-col gap-4">
										<Meter
											label="API calls"
											used={USED.calls}
											limit={limits.calls}
										/>
										<Meter
											label="Seats"
											used={USED.seats}
											limit={limits.seats}
										/>
									</CardContent>
								</Card>

								<Card>
									<CardHeader>
										<CardTitle>Confirm it's you</CardTitle>
										<CardDescription>
											Enter the 6-digit code from your email.
										</CardDescription>
									</CardHeader>
									<CardContent className="flex flex-col gap-3">
										<InputOTP
											value={code}
											onChange={(next) => setCode(next.replace(/\D/g, ""))}
											aria-label="Verification code"
										/>
										<div className="flex h-5 items-center">
											<AnimatePresence initial={false} mode="wait">
												{verified ? (
													<motion.span
														key="verified"
														initial={
															reduced ? false : { opacity: 0, scale: 0.9 }
														}
														animate={{ opacity: 1, scale: 1 }}
														exit={{ opacity: 0 }}
														transition={{
															type: "spring",
															stiffness: 500,
															damping: 28,
														}}
													>
														<Badge className="ui-status ui-status--paid">
															<CheckIcon />
															Verified
														</Badge>
													</motion.span>
												) : (
													<motion.span
														key="hint"
														initial={reduced ? false : { opacity: 0 }}
														animate={{ opacity: 1 }}
														exit={{ opacity: 0 }}
														className="text-[13px] text-(--senly-color-muted-foreground) tabular-nums"
													>
														{code.length} of 6 digits
													</motion.span>
												)}
											</AnimatePresence>
										</div>
									</CardContent>
								</Card>

								<Card className="ui-table-card md:col-span-2">
									<CardHeader>
										<CardTitle>Invoices</CardTitle>
										<CardDescription>Latest billing activity</CardDescription>
									</CardHeader>
									<CardContent className="ui-flush">
										<Table>
											<TableHeader>
												<TableRow>
													<TableHead className="w-[30%]">Invoice</TableHead>
													<TableHead className="w-[20%]">Plan</TableHead>
													<TableHead className="ui-num w-[13%] max-sm:hidden">
														Seats
													</TableHead>
													<TableHead className="w-[19%]">Status</TableHead>
													<TableHead className="w-[18%] max-sm:hidden">
														Date
													</TableHead>
												</TableRow>
											</TableHeader>
											<TableBody>
												{invoices.map((row) => (
													<TableRow key={row.number}>
														<TableCell className="font-mono text-xs">
															<motion.span
																className="inline-block"
																initial={
																	reduced || row.number < FIRST_NEW_INVOICE
																		? false
																		: { opacity: 0, x: -8 }
																}
																animate={{ opacity: 1, x: 0 }}
																transition={{ duration: 0.35, ease: "easeOut" }}
															>
																{invoiceId(row.number)}
															</motion.span>
														</TableCell>
														<TableCell>{PLANS[row.plan].name}</TableCell>
														<TableCell className="ui-num tabular-nums max-sm:hidden">
															{row.seats}
														</TableCell>
														<TableCell>
															<StatusBadge
																status={row.status}
																reduced={reduced}
															/>
														</TableCell>
														<TableCell className="text-(--senly-color-muted-foreground) max-sm:hidden">
															{row.date}
														</TableCell>
													</TableRow>
												))}
											</TableBody>
										</Table>
									</CardContent>
								</Card>
							</div>
							<Toast.Viewport
								data-slot="toaster"
								className="senly-toast__viewport"
							>
								<ToastList />
							</Toast.Viewport>
						</div>
					</Toast.Provider>
				</div>
			</div>
		</MotionConfig>
	);
}

function Meter({
	label,
	used,
	limit,
}: {
	label: string;
	used: number;
	limit: number;
}) {
	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2 text-[13px]">
				<span className="flex items-center gap-2 font-medium">
					{label}
					{used > limit ? (
						<Badge className="ui-status ui-status--open">Over limit</Badge>
					) : null}
				</span>
				<span className="text-(--senly-color-muted-foreground) tabular-nums">
					<NumberFlow
						value={used}
						className="text-(--senly-color-foreground)"
					/>
					{" / "}
					<NumberFlow value={limit} />
				</span>
			</div>
			<Progress
				value={Math.min(100, Math.round((used / limit) * 100))}
				aria-label={label}
			/>
		</div>
	);
}

function StatusBadge({
	status,
	reduced,
}: {
	status: Status;
	reduced: boolean;
}) {
	return (
		<AnimatePresence initial={false} mode="wait">
			<motion.span
				key={status}
				className="inline-flex"
				initial={reduced ? false : { opacity: 0, scale: 0.9 }}
				animate={{ opacity: 1, scale: 1 }}
				exit={{ opacity: 0, scale: 0.9 }}
				transition={{ duration: 0.18 }}
			>
				<Badge
					variant="secondary"
					className={
						status === "draft" ? undefined : `ui-status ui-status--${status}`
					}
				>
					{STATUS_LABEL[status]}
				</Badge>
			</motion.span>
		</AnimatePresence>
	);
}

function ToastList() {
	const manager = Toast.useToastManager();
	return manager.toasts.map((item) => (
		<Toast.Root
			key={item.id}
			toast={item}
			data-slot="toast"
			className="senly-toast"
		>
			<div className="senly-toast__body">
				<Toast.Title className="senly-toast__title" />
				<Toast.Description className="senly-toast__description" />
			</div>
			<Toast.Close className="senly-toast__close" aria-label="Close">
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M12 4 4 12M4 4l8 8"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
					/>
				</svg>
			</Toast.Close>
		</Toast.Root>
	));
}

function CheckIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M3 8.5l3 3 7-7" />
		</svg>
	);
}

function SunIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			className="size-4"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			aria-hidden="true"
		>
			<circle cx="8" cy="8" r="3" />
			<path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06" />
		</svg>
	);
}

function MoonIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			className="size-4"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M13.5 9.6A5.5 5.5 0 0 1 6.4 2.5a5.5 5.5 0 1 0 7.1 7.1Z" />
		</svg>
	);
}
