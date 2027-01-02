import * as z from "zod/mini";

import {
	formatTokenAmount,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	isActiveWalletPayment,
	stablecoinFundingLink,
	type StablecoinFundingLinks,
} from "./stablecoin-checkout";
import { fill } from "./template";
import type {
	WalletBalance,
	WalletBalanceInput,
	WalletConnector,
} from "./wallet";
import {
	walletAttemptRemainingMs,
	type WalletFlowContext,
	type WalletFlowStep,
} from "./wallet-flow";
import { walletNetwork } from "./wallet-resolve";
import { untilAborted } from "./wallets/abort";

type BalanceTarget = {
	connector: WalletConnector;
	input: WalletBalanceInput;
	failed: boolean;
	attemptId: string;
	remaining: string;
};

export type WalletBalanceReading = {
	target: BalanceTarget;
	amount: bigint;
};

function balanceTarget(
	enabled: boolean,
	step: WalletFlowStep,
	context: WalletFlowContext,
): BalanceTarget | null {
	if (
		!enabled ||
		!isActiveWalletPayment(step, context, walletAttemptRemainingMs(context))
	)
		return null;
	const { client, network, asset, attempt, session } = context;
	if (
		!client?.connector.getBalance ||
		!session ||
		context.wallet?.via !== "injected" ||
		network.family !== "evm" ||
		session.walletId !== context.wallet.id ||
		session.chainId !== network.chainId ||
		asset.decimals !== attempt.decimals ||
		!Number.isInteger(asset.decimals) ||
		asset.decimals < 0 ||
		asset.decimals > 255 ||
		!/^\d+$/.test(attempt.remaining) ||
		(context.note !== null && context.note !== "insufficient_funds")
	)
		return null;
	return {
		connector: client.connector,
		input: {
			session,
			network: walletNetwork(network),
			assetId: asset.assetId,
			decimals: asset.decimals,
		},
		failed: context.note === "insufficient_funds",
		attemptId: attempt.id,
		remaining: attempt.remaining,
	};
}

function sameTarget(a: BalanceTarget, b: BalanceTarget) {
	return (
		a.connector === b.connector &&
		a.failed === b.failed &&
		a.attemptId === b.attemptId &&
		a.remaining === b.remaining &&
		a.input.session.walletId === b.input.session.walletId &&
		a.input.session.account.toLowerCase() ===
			b.input.session.account.toLowerCase() &&
		a.input.network.id === b.input.network.id &&
		a.input.network.chainId === b.input.network.chainId &&
		a.input.assetId === b.input.assetId &&
		a.input.decimals === b.input.decimals
	);
}

const baseUnits = z.string().check(z.regex(/^\d+$/));

function validBalance(input: WalletBalanceInput, value: WalletBalance) {
	return (
		value.assetId === input.assetId &&
		value.decimals === input.decimals &&
		baseUnits.safeParse(value.amount).success
	);
}

export function walletCountdownMs(context: WalletFlowContext, now: number) {
	const { attempt } = context;
	if (attempt?.networkDelayed) {
		return Date.parse(attempt.expiresAt) - Date.parse(attempt.serverTime);
	}
	return walletAttemptRemainingMs(context, now);
}

export function watchWalletCountdown(
	step: WalletFlowStep,
	deadline: number | null,
	update: (now: number) => void,
) {
	const visible =
		step === "choosing_method" ||
		step === "phone_list" ||
		step === "showing_instructions";
	if (
		deadline === null ||
		(!visible && step !== "ready") ||
		typeof document === "undefined"
	)
		return;
	const end = deadline;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function tick() {
		clearTimeout(timer);
		if (document.hidden) return;
		const now = Date.now();
		update(now);
		const left = end - now;
		if (left > 0) {
			timer = setTimeout(tick, Math.min(left, visible ? 1000 : 2_147_483_647));
		} else {
			document.removeEventListener("visibilitychange", tick);
		}
	}
	document.addEventListener("visibilitychange", tick);
	tick();
	return () => {
		clearTimeout(timer);
		document.removeEventListener("visibilitychange", tick);
	};
}

const BALANCE_TIMEOUT_MS = 4_000;

export function createWalletBalanceMonitor(
	publish: (reading: WalletBalanceReading | null) => void,
) {
	let active: BalanceTarget | null = null;
	let controller: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let expiresAt = 0;

	function cancel() {
		controller?.abort();
		controller = undefined;
		clearTimeout(timer);
		timer = undefined;
	}

	async function read() {
		cancel();
		publish(null);
		const target = active;
		const remaining = expiresAt - Date.now();
		if (!target?.connector.getBalance || remaining <= 0 || document.hidden)
			return;
		const request = new AbortController();
		controller = request;
		timer = setTimeout(cancel, Math.min(remaining, BALANCE_TIMEOUT_MS));
		try {
			const value = await untilAborted(
				target.connector.getBalance(target.input, request.signal),
				request.signal,
			);
			if (
				request.signal.aborted ||
				Date.now() >= expiresAt ||
				!validBalance(target.input, value)
			)
				return;
			publish({ target, amount: BigInt(value.amount) });
		} catch {
			// An unavailable balance must never stop a buyer from paying.
		} finally {
			if (controller === request) {
				clearTimeout(timer);
				timer = undefined;
				controller = undefined;
			}
		}
	}

	function stop() {
		if (!active) return;
		cancel();
		active = null;
		document.removeEventListener("visibilitychange", refresh);
		window.removeEventListener("blur", cancel);
		window.removeEventListener("focus", refresh);
	}

	function refresh() {
		if (controller && !document.hidden) return;
		void read();
	}

	return {
		update(enabled: boolean, step: WalletFlowStep, current: WalletFlowContext) {
			if (typeof window === "undefined" || (!enabled && !active)) return;
			const next = balanceTarget(enabled, step, current);
			if (!next && !active) return;
			expiresAt = current.attemptDeadline ?? 0;
			if (next && active && sameTarget(active, next)) return;
			stop();
			if (!next) {
				publish(null);
				return;
			}
			active = next;

			document.addEventListener("visibilitychange", refresh);
			window.addEventListener("blur", cancel);
			window.addEventListener("focus", refresh);
			refresh();
		},
		stop,
	};
}

function displayUnits(value: bigint, decimals: number) {
	const formatted = formatTokenAmount(value.toString(), decimals);
	return decimals ? formatted.replace(/\.?0+$/, "") : formatted;
}

export function walletPaymentReview(
	step: WalletFlowStep,
	context: WalletFlowContext,
	links: StablecoinFundingLinks | undefined,
	reading: WalletBalanceReading | null,
	remainingMs: number | null,
) {
	const { attempt, asset, network, note } = context;

	const target =
		remainingMs && reading ? balanceTarget(true, step, context) : null;
	const balance =
		reading && target && sameTarget(reading.target, target)
			? reading.amount
			: null;
	const missing =
		balance !== null && attempt ? BigInt(attempt.remaining) - balance : null;
	const failed = note === "insufficient_funds";
	const short = missing === null ? failed : missing > 0n;
	const link = short
		? stablecoinFundingLink(
				links,
				step,
				{
					note: "insufficient_funds",
					attempt,
					asset,
					network,
					txId: context.txId,
				},
				remainingMs,
			)
		: null;
	const warning =
		short && network && asset && (missing !== null || link)
			? {
					title:
						missing !== null
							? fill(C.balanceTitle, {
									amount: displayUnits(missing, asset.decimals),
									asset: asset.symbol,
									network: network.name,
								})
							: fill(C.shortfallTitle, {
									asset: asset.symbol,
									network: network.name,
								}),
					body:
						balance !== null
							? fill(C.balanceBody, {
									balance: displayUnits(balance, asset.decimals),
									asset: asset.symbol,
								})
							: fill(C.shortfallBody, { asset: asset.symbol }),
					link,
				}
			: null;
	return {
		warning,
		payLabel:
			failed && (balance !== null || link !== null)
				? C.retryAmountLabel
				: C.payAmountLabel,
		hideNotice: failed && balance !== null,
	};
}
