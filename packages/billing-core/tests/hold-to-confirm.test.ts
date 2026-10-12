import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHoldToConfirm, type HoldState } from "../src/hold-to-confirm";

function setup(overrides: { durationMs?: number; undoMs?: number } = {}) {
	const states: HoldState[] = [];
	const onConfirm = vi.fn();
	const onUndo = vi.fn();
	const machine = createHoldToConfirm({
		durationMs: overrides.durationMs ?? 1000,
		undoMs: overrides.undoMs ?? 3000,
		onConfirm,
		onUndo,
		onChange: (state) => states.push(state),
	});
	return { machine, states, onConfirm, onUndo };
}

describe("createHoldToConfirm", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("goes back to idle when released before the hold completes", () => {
		const { machine, states, onConfirm } = setup();
		machine.start();
		vi.advanceTimersByTime(999);
		machine.stop();
		vi.advanceTimersByTime(5000);
		expect(states).toEqual(["holding", "idle"]);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("confirms only after the undo window passes", () => {
		const { machine, states, onConfirm } = setup();
		machine.start();
		vi.advanceTimersByTime(1000);
		expect(machine.state).toBe("pending");
		machine.stop();
		vi.advanceTimersByTime(2999);
		expect(onConfirm).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(states).toEqual(["holding", "pending", "idle"]);
	});

	it("cancels the confirmation on undo", () => {
		const { machine, onConfirm, onUndo } = setup();
		machine.start();
		vi.advanceTimersByTime(1000);
		machine.undo();
		vi.advanceTimersByTime(10_000);
		expect(machine.state).toBe("idle");
		expect(onUndo).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("confirms straight away when there is no undo window", () => {
		const { machine, states, onConfirm } = setup({ undoMs: 0 });
		machine.start();
		vi.advanceTimersByTime(1000);
		expect(states).toEqual(["holding", "idle"]);
		expect(onConfirm).toHaveBeenCalledTimes(1);
	});

	it("ignores a second start while holding or pending", () => {
		const { machine, states } = setup();
		machine.start();
		machine.start();
		vi.advanceTimersByTime(1000);
		machine.start();
		expect(states).toEqual(["holding", "pending"]);
	});

	it("ignores undo outside the pending window", () => {
		const { machine, onUndo } = setup();
		machine.undo();
		machine.start();
		machine.undo();
		expect(onUndo).not.toHaveBeenCalled();
		expect(machine.state).toBe("holding");
	});

	it("commits a pending confirmation on destroy and clears a running hold", () => {
		const pending = setup();
		pending.machine.start();
		vi.advanceTimersByTime(1000);
		pending.machine.destroy();
		expect(pending.onConfirm).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(10_000);
		expect(pending.onConfirm).toHaveBeenCalledTimes(1);

		const holding = setup();
		holding.machine.start();
		holding.machine.destroy();
		vi.advanceTimersByTime(10_000);
		expect(holding.onConfirm).not.toHaveBeenCalled();
	});

	it("calls the latest onConfirm passed through configure", () => {
		const { machine, onConfirm } = setup();
		const latest = vi.fn();
		machine.start();
		machine.configure({ onConfirm: latest });
		vi.advanceTimersByTime(4000);
		expect(onConfirm).not.toHaveBeenCalled();
		expect(latest).toHaveBeenCalledTimes(1);
	});
});
