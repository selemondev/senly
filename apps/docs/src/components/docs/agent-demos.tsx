"use client";

import { Badge } from "@senly/ui/react/badge";
import { Switch } from "@senly/ui/react/switch";
import { ArrowRight, Check, Clock, RotateCcw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";

const SPRING = {
	type: "spring",
	stiffness: 520,
	damping: 36,
	mass: 0.8,
} as const;

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

interface CatalogItem {
	id: string;
	label: string;
	subtitle: string;
	currency: "USD" | "KES";
	amountMinor: number;
	displayAmount: string;
	priceId: string;
}

const CATALOG_ITEMS = [
	{
		id: "gpu-pack",
		label: "Cloud GPU Pack",
		subtitle: "400 compute credits · USDC/USDT",
		currency: "USD",
		amountMinor: 2900,
		displayAmount: "USD 29.00 (USDC/USDT)",
		priceId: "price_0198gpu2900",
	},
	{
		id: "solar-bundle",
		label: "Solar Top-up Bundle",
		subtitle: "50 kWh meter credit",
		currency: "KES",
		amountMinor: 250_000,
		displayAmount: "KES 2,500.00 (20.00 USDC)",
		priceId: "price_0198sol250k",
	},
	{
		id: "enterprise-plan",
		label: "Enterprise Annual",
		subtitle: "Over the USD (USDC/USDT) cap",
		currency: "USD",
		amountMinor: 12_000,
		displayAmount: "USD 120.00 (USDC/USDT)",
		priceId: "price_0198ent120",
	},
	{
		id: "bulk-solar",
		label: "Commercial Solar Pack",
		subtitle: "Over the KES cap",
		currency: "KES",
		amountMinor: 850_000,
		displayAmount: "KES 8,500.00 (68.00 USDC)",
		priceId: "price_0198sol850k",
	},
] as const satisfies readonly CatalogItem[];

const POLICY_LIMITS = {
	USD: 5000,
	KES: 500_000,
} as const;

type OrderStage =
	| "IDLE"
	| "QUOTED"
	| "REQUIRES_APPROVAL"
	| "APPROVED"
	| "CHECKOUT_CREATED"
	| "COMPLETED"
	| "REJECTED";

const STEP_ORDER = [
	{ key: "QUOTED", label: "Quote" },
	{ key: "REQUIRES_APPROVAL", label: "Order" },
	{ key: "APPROVED", label: "Approval" },
	{ key: "CHECKOUT_CREATED", label: "Checkout" },
	{ key: "COMPLETED", label: "Settled" },
] as const;

function stageIndex(stage: OrderStage): number {
	switch (stage) {
		case "IDLE":
			return -1;
		case "QUOTED":
			return 0;
		case "REQUIRES_APPROVAL":
			return 1;
		case "APPROVED":
			return 2;
		case "CHECKOUT_CREATED":
			return 3;
		case "COMPLETED":
			return 4;
		case "REJECTED":
			return 2;
	}
}

interface DemoError {
	status: number;
	code: string;
	message: string;
}

interface DemoEvent {
	id: number;
	type: string;
	detail: string;
}

const STAGE_STATUS: Record<OrderStage, string> = {
	IDLE: "No quote yet",
	QUOTED: "OPEN",
	REQUIRES_APPROVAL: "REQUIRES_APPROVAL",
	APPROVED: "APPROVED",
	CHECKOUT_CREATED: "CHECKOUT_CREATED",
	COMPLETED: "COMPLETED",
	REJECTED: "REJECTED",
};

const STAGE_TONE: Record<OrderStage, string> = {
	IDLE: "bg-[var(--senly-color-border-strong)]",
	QUOTED: "bg-[var(--senly-color-info)]",
	REQUIRES_APPROVAL: "bg-[var(--senly-color-warning)]",
	APPROVED: "bg-[var(--senly-color-info)]",
	CHECKOUT_CREATED: "bg-[var(--senly-color-info)]",
	COMPLETED: "bg-[var(--senly-color-success)]",
	REJECTED: "bg-[var(--senly-color-destructive)]",
};

const SHEET =
	"rounded-2xl bg-[var(--senly-color-card)] shadow-[var(--senly-shadow-card)]";

const CHIP =
	"inline-flex h-5 items-center rounded-full bg-[var(--senly-color-secondary)] px-2 font-mono text-[11px] text-[var(--senly-color-muted-foreground)] tabular-nums";

const PRIMARY_BUTTON =
	"inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--senly-color-primary-border)] bg-[var(--senly-color-primary)] px-3.5 text-[13px] font-medium text-[var(--senly-color-primary-foreground)] transition-colors hover:bg-[var(--senly-color-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--senly-color-ring)]";

const QUIET_BUTTON =
	"inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-[var(--senly-color-muted-foreground)] transition-colors hover:bg-[var(--senly-color-secondary-hover)] hover:text-[var(--senly-color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--senly-color-ring)]";

function minorToMajor(amountMinor: number) {
	return (amountMinor / 100).toLocaleString("en-US", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	});
}

function CapMeter({
	currency,
	spendMinor,
	capMinor,
	allowed,
	onToggle,
}: {
	currency: "USD" | "KES";
	spendMinor: number;
	capMinor: number;
	allowed: boolean;
	onToggle?: (allowed: boolean) => void;
}) {
	const over = !allowed ? spendMinor > 0 : spendMinor > capMinor;
	const ratio = allowed ? Math.min(1, spendMinor / capMinor) : 0;
	return (
		<div className="flex flex-col gap-2.5 px-4 py-3.5">
			<div className="flex h-5 items-center justify-between gap-2">
				<span className="truncate text-[12px] font-medium text-[var(--senly-color-foreground)]">
					{currency === "USD" ? "USD (USDC/USDT)" : currency}
				</span>
				{onToggle ? (
					<label className="flex shrink-0 cursor-pointer items-center gap-2 text-[12px] text-[var(--senly-color-muted-foreground)]">
						{allowed ? "Allowed" : "No cap set"}
						<Switch
							checked={allowed}
							onCheckedChange={onToggle}
							aria-label={`Allow ${currency} in the policy`}
						/>
					</label>
				) : (
					<span className="shrink-0 text-[12px] text-[var(--senly-color-muted-foreground)]">
						Allowed
					</span>
				)}
			</div>
			<div className="relative h-1.5 overflow-hidden rounded-full bg-[var(--senly-color-raised)]">
				<motion.div
					className={`absolute inset-0 origin-left rounded-full ${
						over
							? "bg-[var(--senly-color-destructive)]"
							: "bg-[var(--senly-color-primary)]"
					}`}
					initial={false}
					animate={{ scaleX: ratio }}
					transition={{ duration: 0.32, ease: EASE_OUT }}
				/>
			</div>
			<div className="flex items-baseline justify-between text-[12px] tabular-nums">
				<span
					className={
						over
							? "text-[var(--senly-color-destructive-subtle-foreground)]"
							: "text-[var(--senly-color-foreground)]"
					}
				>
					{allowed ? minorToMajor(spendMinor) : "Refused"}
				</span>
				<span className="text-[var(--senly-color-muted-foreground)] opacity-80">
					{allowed ? `cap ${minorToMajor(capMinor)}` : "no limit entry"}
				</span>
			</div>
		</div>
	);
}

export function AgentOrderDemo() {
	const [identityActive, setIdentityActive] = useState(true);
	const [kesAllowed, setKesAllowed] = useState(true);
	const [selectedItemId, setSelectedItemId] = useState<string>(
		CATALOG_ITEMS[0].id,
	);
	const [stage, setStage] = useState<OrderStage>("IDLE");
	const [error, setError] = useState<DemoError | null>(null);
	const [events, setEvents] = useState<DemoEvent[]>([]);
	const radioName = useId();

	const item =
		CATALOG_ITEMS.find((entry) => entry.id === selectedItemId) ??
		CATALOG_ITEMS[0];
	const currentIdx = stageIndex(stage);

	const pushEvent = (type: string, detail: string) => {
		setEvents((prev) => [{ id: prev.length + 1, type, detail }, ...prev]);
	};

	const checkPolicy = (): DemoError | null => {
		if (!identityActive) {
			return {
				status: 409,
				code: "AGENT_IDENTITY_NOT_ACTIVE",
				message:
					"Identity agi_0198d6b2 is revoked. Reactivate it to quote, order or open checkout.",
			};
		}
		if (item.currency === "KES" && !kesAllowed) {
			return {
				status: 403,
				code: "AGENT_CURRENCY_NOT_AUTHORIZED",
				message:
					"Policy agp_0198f4a1 has no KES limit entry. Caps are never converted across currencies.",
			};
		}
		const maxAmount = POLICY_LIMITS[item.currency];
		if (item.amountMinor > maxAmount) {
			return {
				status: 403,
				code: "AGENT_POLICY_MAX_AMOUNT_EXCEEDED",
				message: `${item.displayAmount} is over the ${item.currency} ${minorToMajor(maxAmount)} cap.`,
			};
		}
		return null;
	};

	const resetFlow = (nextItemId?: string) => {
		if (nextItemId) setSelectedItemId(nextItemId);
		setStage("IDLE");
		setError(null);
		setEvents([]);
	};

	const guarded = (run: () => void) => () => {
		const refusal = checkPolicy();
		if (refusal) {
			setError(refusal);
			return;
		}
		setError(null);
		run();
	};

	const handleCreateQuote = guarded(() => {
		setStage("QUOTED");
		pushEvent("agent_quote.created", `agq_0198c10a · ${item.displayAmount}`);
	});

	const handlePlaceOrder = guarded(() => {
		setStage("REQUIRES_APPROVAL");
		pushEvent("agent_quote.updated", "agq_0198c10a · ACCEPTED");
		pushEvent("agent_order.created", "ago_0198e29b · REQUIRES_APPROVAL");
	});

	const handleApprove = () => {
		setError(null);
		setStage("APPROVED");
		pushEvent(
			"agent_order.updated",
			"ago_0198e29b · APPROVED by ops@acme.example",
		);
	};

	const handleReject = () => {
		setError(null);
		setStage("REJECTED");
		pushEvent(
			"agent_order.updated",
			"ago_0198e29b · REJECTED by ops@acme.example",
		);
	};

	const handleCreateCheckout = guarded(() => {
		setStage("CHECKOUT_CREATED");
		pushEvent("checkout_session.created", "cs_0198a77f · pm_0198saved");
		pushEvent("agent_order.updated", "ago_0198e29b · CHECKOUT_CREATED");
	});

	const handleConfirmPayment = () => {
		setError(null);
		setStage("COMPLETED");
		pushEvent(
			"checkout_session.completed",
			`cs_0198a77f · ${item.displayAmount}`,
		);
		pushEvent("agent_order.updated", "ago_0198e29b · COMPLETED");
	};

	const objectId =
		stage === "IDLE"
			? item.priceId
			: stage === "QUOTED"
				? "agq_0198c10a"
				: "ago_0198e29b";
	const approvals =
		stage === "APPROVED" ||
		stage === "CHECKOUT_CREATED" ||
		stage === "COMPLETED"
			? "1 of 1 · ops@acme.example"
			: stage === "REJECTED"
				? "0 of 1 · rejected by ops@acme.example"
				: "0 of 1";

	return (
		<div className="senly-showcase-shell not-prose my-8 text-[var(--senly-color-foreground)]">
			<div className="flex items-center justify-between gap-3 px-4 pt-3 pb-3.5">
				<div className="flex min-w-0 items-center gap-2">
					<span className="truncate text-[15px] font-semibold tracking-tight">
						Procurement assistant
					</span>
					<span className="hidden sm:block">
						<span className={CHIP}>agi_0198d6b2</span>
					</span>
				</div>
				<label className="flex shrink-0 cursor-pointer items-center gap-2 text-[12px] text-[var(--senly-color-muted-foreground)]">
					<span
						className={`size-1.5 rounded-full ${
							identityActive
								? "bg-[var(--senly-color-success)]"
								: "bg-[var(--senly-color-destructive)]"
						}`}
						aria-hidden="true"
					/>
					{identityActive ? "Active" : "Revoked"}
					<Switch
						checked={identityActive}
						onCheckedChange={(checked) => {
							setIdentityActive(checked);
							setError(null);
						}}
						aria-label="Agent identity active"
					/>
				</label>
			</div>

			<div className={SHEET}>
				<ol
					className="grid grid-cols-5 gap-1 px-4 pt-4 sm:gap-1.5"
					aria-label="Order progress"
				>
					{STEP_ORDER.map((step, idx) => {
						const rejectedHere = stage === "REJECTED" && idx === 2;
						const done = currentIdx > idx || stage === "COMPLETED";
						const reached = done || currentIdx === idx;
						return (
							<li
								key={step.key}
								className="flex flex-col gap-2"
								aria-current={currentIdx === idx ? "step" : undefined}
							>
								<span className="relative h-1 overflow-hidden rounded-full bg-[var(--senly-color-raised)]">
									<motion.span
										className={`absolute inset-0 origin-left rounded-full ${
											rejectedHere
												? "bg-[var(--senly-color-destructive)]"
												: "bg-[var(--senly-color-primary)]"
										}`}
										initial={false}
										animate={{ scaleX: reached || rejectedHere ? 1 : 0 }}
										transition={{ duration: 0.32, ease: EASE_OUT }}
									/>
								</span>
								<span
									className={`truncate text-[11px] sm:text-[12px] ${
										rejectedHere
											? "text-[var(--senly-color-destructive-subtle-foreground)]"
											: reached
												? "text-[var(--senly-color-foreground)]"
												: "text-[var(--senly-color-muted-foreground)] opacity-80"
									}`}
								>
									{rejectedHere ? "Rejected" : step.label}
								</span>
							</li>
						);
					})}
				</ol>

				<div className="px-2 pt-3 pb-2">
					<div className="px-2 pb-1.5 text-[12px] text-[var(--senly-color-muted-foreground)]">
						Item the agent quotes
					</div>
					<div
						role="radiogroup"
						aria-label="Item the agent quotes"
						className="flex flex-col gap-1.5"
					>
						{CATALOG_ITEMS.map((entry) => {
							const selected = entry.id === item.id;
							const overCap = entry.amountMinor > POLICY_LIMITS[entry.currency];
							return (
								<label
									key={entry.id}
									className={`flex h-14 cursor-pointer items-center gap-3 rounded-xl border px-2.5 transition-colors has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-[var(--senly-color-ring)] ${
										selected
											? "border-[var(--senly-color-primary)] bg-[color-mix(in_oklab,var(--senly-color-primary)_6%,transparent)]"
											: "border-transparent hover:bg-[color-mix(in_oklab,var(--senly-color-primary)_8%,transparent)]"
									}`}
								>
									<input
										type="radio"
										name={radioName}
										className="sr-only"
										checked={selected}
										onChange={() => resetFlow(entry.id)}
									/>
									<span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--senly-color-muted)] text-[11px] font-medium text-[var(--senly-color-muted-foreground)] shadow-[inset_0_0_0_1px_var(--senly-color-border)]">
										{entry.currency}
									</span>
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate text-[13px] font-medium">
											{entry.label}
										</span>
										<span
											className={`truncate text-[12px] ${
												overCap
													? "text-[var(--senly-color-warning-subtle-foreground)]"
													: "text-[var(--senly-color-muted-foreground)]"
											}`}
										>
											{entry.subtitle}
										</span>
									</span>
									<span className="text-[13px] tabular-nums">
										{minorToMajor(entry.amountMinor)}
									</span>
									<span
										className={`flex size-4 shrink-0 items-center justify-center rounded-full transition-colors ${
											selected
												? "bg-[var(--senly-color-primary)] text-[var(--senly-color-primary-foreground)]"
												: "shadow-[inset_0_0_0_1px_var(--senly-color-border-strong)]"
										}`}
										aria-hidden="true"
									>
										{selected ? (
											<Check className="size-2.5" strokeWidth={3} />
										) : null}
									</span>
								</label>
							);
						})}
					</div>
				</div>

				<div className="border-t border-[var(--senly-color-border)]">
					<div className="flex items-center justify-between px-4 pt-3.5">
						<span className="text-[12px] text-[var(--senly-color-muted-foreground)]">
							Spend caps
						</span>
						<span className="font-mono text-[11px] text-[var(--senly-color-muted-foreground)] opacity-80">
							agp_0198f4a1
						</span>
					</div>
					<div className="grid grid-cols-2 divide-x divide-[var(--senly-color-border)]">
						<CapMeter
							currency="USD"
							spendMinor={item.currency === "USD" ? item.amountMinor : 0}
							capMinor={POLICY_LIMITS.USD}
							allowed
						/>
						<CapMeter
							currency="KES"
							spendMinor={item.currency === "KES" ? item.amountMinor : 0}
							capMinor={POLICY_LIMITS.KES}
							allowed={kesAllowed}
							onToggle={(allowed) => {
								setKesAllowed(allowed);
								setError(null);
							}}
						/>
					</div>
				</div>

				<div className="border-t border-[var(--senly-color-border)] px-4 py-3.5">
					<div className="flex items-center justify-between gap-3">
						<div className="flex min-w-0 items-center gap-2">
							<span
								className={`size-1.5 shrink-0 rounded-full ${STAGE_TONE[stage]}`}
								aria-hidden="true"
							/>
							<span
								className={`truncate text-[12px] ${stage === "IDLE" ? "text-[var(--senly-color-muted-foreground)]" : "font-mono"}`}
							>
								{STAGE_STATUS[stage]}
							</span>
						</div>
						<span className="font-mono text-[12px] text-[var(--senly-color-muted-foreground)] tabular-nums">
							{objectId}
						</span>
					</div>
					<div className="mt-1.5 flex items-center justify-between gap-3 text-[12px] text-[var(--senly-color-muted-foreground)]">
						<span>Approvals {approvals}</span>
						<span className="font-mono">cus_0198acme</span>
					</div>
					<AnimatePresence initial={false}>
						{error ? (
							<motion.div
								key={error.code}
								initial={{ opacity: 0, y: 4 }}
								animate={{ opacity: 1, y: 0 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.18, ease: EASE_OUT }}
								role="alert"
								className="mt-3 rounded-xl bg-[var(--senly-color-destructive-subtle)] px-3 py-2.5"
							>
								<div className="font-mono text-[12px] text-[var(--senly-color-destructive-subtle-foreground)]">
									{error.status} {error.code}
								</div>
								<p className="mt-1 text-[12px] text-[var(--senly-color-destructive-subtle-foreground)]">
									{error.message}
								</p>
							</motion.div>
						) : null}
					</AnimatePresence>
				</div>
			</div>

			<div className={`${SHEET} mt-2`}>
				<div className="flex items-center justify-between px-4 py-3">
					<span className="text-[13px] font-medium">Webhook events</span>
					<span className="font-mono text-[11px] text-[var(--senly-color-muted-foreground)] tabular-nums">
						{events.length}
					</span>
				</div>
				<div
					className="border-t border-[var(--senly-color-border)]"
					aria-live="polite"
				>
					{events.length === 0 ? (
						<p className="px-4 py-4 text-[12px] text-[var(--senly-color-muted-foreground)] opacity-80">
							Events appear here as the order moves
						</p>
					) : (
						<ul className="max-h-44 overflow-y-auto py-1.5">
							<AnimatePresence initial={false}>
								{events.map((ev) => (
									<motion.li
										key={ev.id}
										initial={{ opacity: 0, y: -4 }}
										animate={{ opacity: 1, y: 0 }}
										transition={{ duration: 0.18, ease: EASE_OUT }}
										className="grid grid-cols-[20px_minmax(0,1fr)] items-baseline gap-x-2 px-4 py-1.5 font-mono text-[12px] sm:grid-cols-[20px_200px_minmax(0,1fr)]"
									>
										<span className="text-[var(--senly-color-muted-foreground)] tabular-nums">
											{String(ev.id).padStart(2, "0")}
										</span>
										<span className="truncate text-[var(--senly-color-info)]">
											{ev.type}
										</span>
										<span className="col-start-2 truncate font-sans text-[var(--senly-color-muted-foreground)] tabular-nums sm:col-start-auto">
											{ev.detail}
										</span>
									</motion.li>
								))}
							</AnimatePresence>
						</ul>
					)}
				</div>
			</div>

			<div className="flex items-center justify-between gap-3 px-2 pt-2 pb-0.5">
				<span className="pl-2 text-[12px] text-[var(--senly-color-muted-foreground)] tabular-nums">
					{item.displayAmount}
				</span>
				<div className="flex items-center gap-1">
					<button
						type="button"
						onClick={() => resetFlow()}
						aria-label="Reset demo"
						title="Reset demo"
						className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--senly-color-muted-foreground)] transition-colors hover:bg-[var(--senly-color-secondary-hover)] hover:text-[var(--senly-color-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--senly-color-ring)]"
					>
						<RotateCcw className="size-3.5" aria-hidden="true" />
					</button>
					{stage === "IDLE" ? (
						<button
							type="button"
							className={PRIMARY_BUTTON}
							onClick={handleCreateQuote}
						>
							Create quote
							<ArrowRight className="size-3.5" aria-hidden="true" />
						</button>
					) : null}
					{stage === "QUOTED" ? (
						<button
							type="button"
							className={PRIMARY_BUTTON}
							onClick={handlePlaceOrder}
						>
							Place order
							<ArrowRight className="size-3.5" aria-hidden="true" />
						</button>
					) : null}
					{stage === "REQUIRES_APPROVAL" ? (
						<>
							<button
								type="button"
								className={QUIET_BUTTON}
								onClick={handleReject}
							>
								Reject
							</button>
							<button
								type="button"
								className={PRIMARY_BUTTON}
								onClick={handleApprove}
							>
								Approve
							</button>
						</>
					) : null}
					{stage === "APPROVED" ? (
						<button
							type="button"
							className={PRIMARY_BUTTON}
							onClick={handleCreateCheckout}
						>
							Open checkout
							<ArrowRight className="size-3.5" aria-hidden="true" />
						</button>
					) : null}
					{stage === "CHECKOUT_CREATED" ? (
						<button
							type="button"
							className={PRIMARY_BUTTON}
							onClick={handleConfirmPayment}
						>
							Customer pays
							<ArrowRight className="size-3.5" aria-hidden="true" />
						</button>
					) : null}
					{stage === "COMPLETED" || stage === "REJECTED" ? (
						<button
							type="button"
							className={PRIMARY_BUTTON}
							onClick={() => resetFlow()}
						>
							Run again
						</button>
					) : null}
				</div>
			</div>
		</div>
	);
}

type X402Scenario = "unpaid" | "paid" | "unconfirmed" | "replay";

interface X402TraceStep {
	label: string;
	detail: string;
	state: "ok" | "warn" | "fail";
}

interface X402Result {
	status: number;
	code: string;
	headerName: string;
	headerValue: string;
	body: string;
	steps: readonly X402TraceStep[];
}

const X402_SCENARIOS = {
	unpaid: {
		status: 402,
		code: "X402_PAYMENT_REQUIRED",
		headerName: "PAYMENT-REQUIRED",
		headerValue:
			'base64({"x402Version":2,"accepts":[{"scheme":"exact","network":"eip155:8453","amount":"50000","asset":"USDC"}]})',
		body: JSON.stringify(
			{
				error: {
					code: "X402_PAYMENT_REQUIRED",
					message: "Payment required for GET /v1/market-data/quote",
				},
			},
			null,
			2,
		),
		steps: [
			{
				label: "Header check",
				detail: "No PAYMENT-SIGNATURE header present on request.",
				state: "warn",
			},
			{
				label: "Challenge returned",
				detail: "Responded 402 with PAYMENT-REQUIRED terms; wrote nothing.",
				state: "ok",
			},
		],
	},
	paid: {
		status: 200,
		code: "DELIVERED",
		headerName: "PAYMENT-RESPONSE",
		headerValue:
			'base64({"success":true,"transaction":"0x9f2c...8b1a","network":"eip155:8453","payer":"0x2222...2222"})',
		body: JSON.stringify(
			{
				symbol: "BTC-USD",
				price: "94210.50",
				payment_id: "x402_0198d6b2",
			},
			null,
			2,
		),
		steps: [
			{
				label: "Policy & window",
				detail: "validBefore inside 5s..120s; USD 0.05 within policy cap.",
				state: "ok",
			},
			{
				label: "Facilitator /verify",
				detail: "EIP-3009 signature valid; recorded payment intent.",
				state: "ok",
			},
			{
				label: "Handler execution",
				detail: "Ran under 30s claim deadline and returned 200.",
				state: "ok",
			},
			{
				label: "Facilitator /settle + RPC",
				detail: "Confirmed exact USDC transfer and nonce on Base.",
				state: "ok",
			},
		],
	},
	unconfirmed: {
		status: 503,
		code: "X402_SETTLEMENT_UNCONFIRMED",
		headerName: "Cache-Control",
		headerValue: "no-store",
		body: JSON.stringify(
			{
				error: {
					code: "X402_SETTLEMENT_UNCONFIRMED",
					reason: "not_detected",
					message: "Retry the same request with the same PAYMENT-SIGNATURE.",
				},
			},
			null,
			2,
		),
		steps: [
			{
				label: "Facilitator /settle",
				detail: "Submitted once; polled chain RPC at 0s, 1s, 2s, and 4s.",
				state: "ok",
			},
			{
				label: "RPC confirmation timeout",
				detail: "Transfer not seen in 4s; marked UNCONFIRMED and freed claim.",
				state: "warn",
			},
			{
				label: "Safe retry contract",
				detail: "Caller retries the same signature; Senly never charges twice.",
				state: "ok",
			},
		],
	},
	replay: {
		status: 409,
		code: "X402_PAYMENT_ALREADY_USED",
		headerName: "Cache-Control",
		headerValue: "no-store",
		body: JSON.stringify(
			{
				error: {
					code: "X402_PAYMENT_ALREADY_USED",
					message: "Payment x402_0198d6b2 is already DELIVERED.",
				},
			},
			null,
			2,
		),
		steps: [
			{
				label: "Replay detection",
				detail: "Signature matches DELIVERED payment x402_0198d6b2.",
				state: "fail",
			},
			{
				label: "Short-circuit refusal",
				detail: "Returned 409 before calling facilitator or route handler.",
				state: "fail",
			},
		],
	},
} as const satisfies Record<X402Scenario, X402Result>;

export function X402RouteDemo() {
	const groupId = useId();
	const [scenario, setScenario] = useState<X402Scenario>("unpaid");
	const result = X402_SCENARIOS[scenario];

	const statusTone =
		result.status === 200
			? {
					bg: "var(--senly-color-success-subtle)",
					fg: "var(--senly-color-success-subtle-foreground)",
				}
			: result.status === 402
				? {
						bg: "var(--senly-color-warning-subtle)",
						fg: "var(--senly-color-warning-subtle-foreground)",
					}
				: {
						bg: "var(--senly-color-destructive-subtle)",
						fg: "var(--senly-color-destructive-subtle-foreground)",
					};

	return (
		<div className="senly-showcase-shell not-prose my-8">
			<div className="flex flex-wrap items-center justify-between gap-3 px-3 pt-1.5 pb-2.5">
				<div className="flex flex-wrap items-center gap-2 font-mono text-xs">
					<Badge variant="outline">GET</Badge>
					<span className="font-semibold text-fd-foreground">
						/v1/market-data/quote
					</span>
					<span className="font-sans text-[11px] text-fd-muted-foreground tabular-nums">
						USD 0.05 on Base USDC
					</span>
				</div>

				<div
					className="senly-showcase-segmented"
					role="tablist"
					aria-label="x402 request scenario"
				>
					{(
						[
							["unpaid", "402"],
							["paid", "200 Paid"],
							["unconfirmed", "503 Slow"],
							["replay", "409 Replay"],
						] as const
					).map(([key, label]) => {
						const active = scenario === key;
						return (
							<button
								key={key}
								type="button"
								role="tab"
								aria-selected={active}
								onClick={() => setScenario(key)}
								className={`relative z-0 cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
									active
										? "text-fd-foreground"
										: "text-fd-muted-foreground hover:text-fd-foreground"
								}`}
							>
								{active ? (
									<motion.span
										layoutId={`x402-tab-${groupId}`}
										transition={SPRING}
										className="absolute inset-0 -z-10 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/8%),inset_0_0_0_1px_rgb(0_0_0/7%)] dark:bg-white/14 dark:shadow-[0_1px_3px_rgb(0_0_0/28%),inset_0_0_0_1px_rgb(255_255_255/12%)]"
									/>
								) : null}
								{label}
							</button>
						);
					})}
				</div>
			</div>

			<div className="senly-showcase-stage p-5 sm:p-6">
				<AnimatePresence mode="wait">
					<motion.div
						key={scenario}
						initial={{ opacity: 0, y: 6 }}
						animate={{ opacity: 1, y: 0 }}
						exit={{ opacity: 0, y: -4 }}
						transition={{ duration: 0.18, ease: EASE_OUT }}
						className="grid gap-5 lg:grid-cols-12"
					>
						<div className="flex flex-col gap-3 lg:col-span-5">
							<div className="flex items-center justify-between">
								<span className="inline-flex items-center gap-1.5 text-xs font-semibold text-fd-foreground">
									<Clock className="size-3.5 text-fd-muted-foreground" />
									Execution trace
								</span>
								<span
									className="rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold"
									style={{
										backgroundColor: statusTone.bg,
										color: statusTone.fg,
									}}
								>
									{result.status} {result.code}
								</span>
							</div>

							<ol className="flex flex-col gap-2">
								{result.steps.map((step, index) => (
									<li
										key={step.label}
										className="flex items-start gap-2.5 rounded-xl border border-fd-border bg-fd-background p-3 shadow-[0_1px_2px_rgb(0_0_0/3%)]"
									>
										<span
											className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold ${
												step.state === "ok"
													? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
													: step.state === "warn"
														? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
														: "bg-red-500/12 text-red-700 dark:text-red-400"
											}`}
										>
											{index + 1}
										</span>
										<div className="flex flex-col gap-0.5">
											<span className="text-xs font-semibold text-fd-foreground">
												{step.label}
											</span>
											<span className="text-[11px] leading-relaxed text-fd-muted-foreground">
												{step.detail}
											</span>
										</div>
									</li>
								))}
							</ol>
						</div>

						<div className="flex flex-col lg:col-span-7">
							<div className="flex h-full flex-col overflow-hidden rounded-xl border border-fd-border bg-[#111114] text-[#e4e4e7]">
								<div className="flex items-center justify-between border-b border-white/8 px-4 py-2.5 font-mono text-[11px]">
									<span className="text-white/75">
										HTTP/1.1 {result.status} {result.code}
									</span>
									<span className="text-white/40">application/json</span>
								</div>
								<div className="border-b border-white/8 bg-white/[0.02] px-4 py-2.5 font-mono text-[11px] break-all">
									<span className="font-semibold text-amber-300">
										{result.headerName}:
									</span>{" "}
									<span className="text-white/70">{result.headerValue}</span>
								</div>
								<pre className="m-0 flex-1 overflow-x-auto p-4 font-mono text-xs leading-relaxed text-emerald-300/95">
									{result.body}
								</pre>
							</div>
						</div>
					</motion.div>
				</AnimatePresence>
			</div>
		</div>
	);
}
