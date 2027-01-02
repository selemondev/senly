// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { createActor } from "xstate";

import type { WalletBalance, WalletConnector } from "../src/wallet";
import {
	createWalletBalanceMonitor,
	type WalletBalanceReading,
	walletPaymentReview,
	watchWalletCountdown,
} from "../src/wallet-balance";
import { walletFlowMachine, type WalletFlowContext } from "../src/wallet-flow";
import {
	SIMULATED_ACCOUNT,
	SIMULATED_INJECTED_WALLET,
	SIMULATED_NETWORKS,
	simulatedAttemptView,
	simulatedStablecoin,
} from "./support/wallet-simulation";

const network = SIMULATED_NETWORKS[0]!;
const asset = network.assets[0]!;
const session = {
	walletId: SIMULATED_INJECTED_WALLET.id,
	account: SIMULATED_ACCOUNT,
	chainId: network.chainId,
};
const links = { base: { USDC: "https://example.com/fund" } };
const balance = (amount: string): WalletBalance => ({
	amount,
	decimals: asset.decimals,
	assetId: asset.assetId,
});
const monitors = new Set<ReturnType<typeof createWalletBalanceMonitor>>();

function setup(getBalance?: WalletConnector["getBalance"]) {
	const sim = simulatedStablecoin();
	if (getBalance) sim.client.connector.getBalance = getBalance;
	const context: WalletFlowContext = {
		...createActor(walletFlowMachine, { input: sim.input }).getSnapshot()
			.context,
		network,
		asset,
		session,
		client: sim.client,
		wallet: SIMULATED_INJECTED_WALLET,
		attempt: simulatedAttemptView(),
		attemptDeadline: Date.now() + 60_000,
	};
	let reading: WalletBalanceReading | null = null;
	const publish = vi.fn((value: WalletBalanceReading | null) => {
		reading = value;
	});
	const monitor = createWalletBalanceMonitor(publish);
	monitors.add(monitor);
	return {
		context,
		monitor,
		publish,
		review: (current = context) =>
			walletPaymentReview("ready", current, links, reading, 60_000),
	};
}

describe("wallet balance checks", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		for (const monitor of monitors) monitor.stop();
		monitors.clear();
		vi.useRealTimers();
	});
	it("avoids reads by default, after broadcast, outside review and on the wrong wallet or network", () => {
		const read = vi.fn(async () => balance("0"));
		const { context, monitor } = setup(read);
		monitor.update(false, "ready", context);
		monitor.update(true, "awaiting_signature", context);
		for (const change of [
			{ txId: "pending" },
			{ attemptDeadline: Date.now() },
			{ attempt: simulatedAttemptView({ networkDelayed: true }) },
			{ attempt: simulatedAttemptView({ txId: "sent" }) },
			{ session: { ...session, chainId: "1" } },
			{
				wallet: { ...SIMULATED_INJECTED_WALLET, via: "walletconnect" as const },
			},
			{ note: "insufficient_fee_funds" as const },
		])
			monitor.update(true, "ready", { ...context, ...change });
		expect(read).not.toHaveBeenCalled();
	});
	it("compares the remaining base units without rounding above the safe integer range", async () => {
		const read = vi.fn(async () => balance("9007199254740993000000"));
		const { context, monitor, review } = setup(read);
		context.attempt = simulatedAttemptView({
			stage: "partially_paid",
			amount: "10000000000000000000000",
			remaining: "9007199254740993000001",
		});
		monitor.update(true, "ready", context);
		await vi.advanceTimersByTimeAsync(0);
		expect(review().warning?.title).toBe("0.000001 more USDC needed on Base");
		expect(review().warning?.body).toContain("9007199254740993 USDC");
		context.attempt = {
			...context.attempt,
			remaining: "9007199254740993000000",
		};
		expect(review().warning).toBeNull();
		monitor.update(true, "ready", context);
		await vi.advanceTimersByTimeAsync(0);
		expect(read).toHaveBeenCalledTimes(2);
		expect(review().warning).toBeNull();
	});
	it("discards late reads and clears the previous shortfall immediately when accounts change", async () => {
		const pending = Promise.withResolvers<WalletBalance>();
		const read = vi
			.fn(async () => balance("10354213"))
			.mockResolvedValueOnce(balance("20"))
			.mockReturnValueOnce(pending.promise);
		const { context, monitor, review, publish } = setup(read);
		monitor.update(true, "ready", context);
		await vi.advanceTimersByTimeAsync(0);
		expect(review().warning?.link?.hostname).toBe("example.com");
		window.dispatchEvent(new Event("focus"));
		const next = {
			...context,
			session: {
				...session,
				account: "0x2222222222222222222222222222222222222222",
			},
		};
		monitor.update(true, "ready", next);
		expect(review(next).warning).toBeNull();
		await vi.advanceTimersByTimeAsync(0);
		const calls = publish.mock.calls.length;
		pending.resolve(balance("0"));
		await vi.advanceTimersByTimeAsync(0);
		expect(publish).toHaveBeenCalledTimes(calls);
		expect(review(next).warning).toBeNull();
	});
	it("refreshes once after returning from funding even if the original read is unfinished", async () => {
		const stale = Promise.withResolvers<WalletBalance>();
		const read = vi
			.fn(async () => balance("15000000"))
			.mockReturnValueOnce(stale.promise);
		const { monitor, context, review } = setup(read);
		monitor.update(true, "ready", context);
		window.dispatchEvent(new Event("blur"));
		window.dispatchEvent(new Event("focus"));
		stale.resolve(balance("0"));
		await vi.advanceTimersByTimeAsync(0);
		expect(review().warning).toBeNull();
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("updates a visible countdown each second but wakes review only at expiry and stops after submission", () => {
		const update = vi.fn();
		const start = Date.now();
		const end = start + 10_000;
		const baseline = vi.getTimerCount();
		const stop = watchWalletCountdown("choosing_method", end, update);
		vi.advanceTimersByTime(2000);
		expect(update).toHaveBeenLastCalledWith(start + 2000);
		stop?.();
		update.mockClear();
		const leave = watchWalletCountdown("ready", end, update);
		vi.advanceTimersByTime(7999);
		expect(update).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		expect(update).toHaveBeenLastCalledWith(end);
		leave?.();
		watchWalletCountdown("submitted", end + 10_000, update);
		expect(vi.getTimerCount()).toBe(baseline);
	});

	it("does not let a sufficient reading hide a new wallet rejection during a batched update", async () => {
		const read = vi
			.fn(async () => balance("10354213"))
			.mockResolvedValueOnce(balance("10354213"))
			.mockRejectedValueOnce(new Error("offline"));
		const { context, monitor, review } = setup(read);
		monitor.update(true, "ready", context);
		await vi.advanceTimersByTimeAsync(0);
		const failed = { ...context, note: "insufficient_funds" as const };
		expect(review(failed).warning?.title).toBe("Not enough USDC on Base");
		monitor.update(true, "ready", failed);
		await vi.advanceTimersByTimeAsync(0);
		expect(review(failed).warning?.title).toBe("Not enough USDC on Base");
		expect(review(failed).hideNotice).toBe(false);
	});
	it("ignores invalid replies and remains usable without a balance reader", async () => {
		for (const reply of [
			undefined,
			balance("-1"),
			balance("1.2"),
			{ ...balance("0"), assetId: "other" },
			{ ...balance("0"), decimals: 18 },
		]) {
			const { monitor, context, review } = setup(
				reply ? async () => reply : undefined,
			);
			monitor.update(true, "ready", context);
			await vi.advanceTimersByTimeAsync(0);
			expect(review().warning).toBeNull();
			expect(review().payLabel).toBe("Pay {amount} {asset}");
		}
	});
	it("bounds hung reads and detaches listeners and timers on repeated mount and teardown", async () => {
		const signals: AbortSignal[] = [];
		const pending = Promise.withResolvers<WalletBalance>();
		const { monitor, context, publish } = setup((_, signal) => {
			signals.push(signal);
			return pending.promise;
		});
		const baseline = vi.getTimerCount();
		for (let i = 0; i < 25; i++) {
			monitor.update(true, "ready", context);
			monitor.update(true, "ready", {
				...context,
				attempt: simulatedAttemptView(),
			});
			window.dispatchEvent(new Event("focus"));
			document.dispatchEvent(new Event("visibilitychange"));
			monitor.stop();
			expect(signals.at(-1)?.aborted).toBe(true);
		}
		expect(signals).toHaveLength(25);
		expect(vi.getTimerCount()).toBe(baseline);
		monitor.update(true, "ready", context);
		await vi.advanceTimersByTimeAsync(4000);
		expect(signals.at(-1)?.aborted).toBe(true);
		window.dispatchEvent(new Event("focus"));
		expect(signals).toHaveLength(27);
		monitor.stop();
		const calls = publish.mock.calls.length;
		window.dispatchEvent(new Event("focus"));
		document.dispatchEvent(new Event("visibilitychange"));
		pending.resolve(balance("0"));
		await vi.advanceTimersByTimeAsync(0);
		expect(publish).toHaveBeenCalledTimes(calls);
		expect(vi.getTimerCount()).toBe(baseline);
	});
});
