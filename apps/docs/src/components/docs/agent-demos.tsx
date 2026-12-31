"use client";

import { Switch } from "@senly/ui/react/switch";
import { ArrowRight, Check, RotateCcw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";

import type { Example } from "../../lib/regional-examples";
import { useExampleCurrency } from "./example-currency";

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

interface CatalogItem {
	id: string;
	label: string;
	subtitle: string;
	currency: Example["currency"];
	amountMinor: number;
	displayAmount: string;
	priceId: string;
}

function catalogItems(local: Example["currency"]) {
	return [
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
			currency: local,
			amountMinor: 250_000,
			displayAmount: `${local} 2,500.00`,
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
			subtitle: `Over the ${local} cap`,
			currency: local,
			amountMinor: 850_000,
			displayAmount: `${local} 8,500.00`,
			priceId: "price_0198sol850k",
		},
	] as const satisfies readonly CatalogItem[];
}

function policyLimit(currency: Example["currency"]) {
	return currency === "USD" ? 4000 : 500_000;
}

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
	currency: Example["currency"];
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
	const currency = useExampleCurrency();
	const local = currency === "USD" ? "EUR" : currency;
	const items = catalogItems(local);
	const [identityActive, setIdentityActive] = useState(true);
	const [localAllowed, setLocalAllowed] = useState(true);
	const [selectedItemId, setSelectedItemId] = useState<string>(items[0].id);
	const [stage, setStage] = useState<OrderStage>("IDLE");
	const [error, setError] = useState<DemoError | null>(null);
	const [events, setEvents] = useState<DemoEvent[]>([]);
	const radioName = useId();

	const item = items.find((entry) => entry.id === selectedItemId) ?? items[0];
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
		if (item.currency === local && !localAllowed) {
			return {
				status: 403,
				code: "AGENT_CURRENCY_NOT_AUTHORIZED",
				message: `Policy agp_0198f4a1 has no ${local} limit entry. Caps are never converted across currencies.`,
			};
		}
		const maxAmount = policyLimit(item.currency);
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
						{items.map((entry) => {
							const selected = entry.id === item.id;
							const overCap = entry.amountMinor > policyLimit(entry.currency);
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
							capMinor={policyLimit("USD")}
							allowed
						/>
						<CapMeter
							currency={local}
							spendMinor={item.currency === local ? item.amountMinor : 0}
							capMinor={policyLimit(local)}
							allowed={localAllowed}
							onToggle={(allowed) => {
								setLocalAllowed(allowed);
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
