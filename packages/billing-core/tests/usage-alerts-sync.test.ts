import { describe, expect, it } from "vitest";

import {
	serializeUsageAlerts,
	type UsageAlertsValue,
} from "../src/usage-alerts";
import {
	emitUsageAlertsValue,
	receiveUsageAlertsValue,
	startUsageAlertsValueSync,
	type UsageAlertsValueSync,
} from "../src/usage-alerts-sync";

const loaded: UsageAlertsValue = { rules: {}, channels: ["email"] };
const edited: UsageAlertsValue = {
	rules: { api: { thresholds: [50], custom: null, stopAtLimit: false } },
	channels: ["email"],
};
const other: UsageAlertsValue = { rules: {}, channels: ["sms"] };

function receive(sync: UsageAlertsValueSync, value?: UsageAlertsValue) {
	const change = receiveUsageAlertsValue(sync, value);
	if (!change) throw new Error("expected a change");
	return change;
}

describe("UsageAlerts value sync", () => {
	it("starts from the mounted value and has emitted nothing", () => {
		expect(startUsageAlertsValueSync(loaded)).toEqual({
			hostKey: serializeUsageAlerts(loaded),
			emittedKey: undefined,
		});
		expect(startUsageAlertsValueSync(undefined)).toEqual({
			hostKey: undefined,
			emittedKey: undefined,
		});
	});

	it("reports no change while the host value keeps the same content", () => {
		const sync = startUsageAlertsValueSync(loaded);
		expect(receiveUsageAlertsValue(sync, { ...loaded })).toBeNull();
		expect(
			receiveUsageAlertsValue(startUsageAlertsValueSync(undefined), undefined),
		).toBeNull();
	});

	it("resets on a value the host replaces", () => {
		const change = receive(startUsageAlertsValueSync(loaded), other);
		expect(change.resetTo).toBe(other);
		expect(change.sync.hostKey).toBe(serializeUsageAlerts(other));
	});

	it("does not reset when the host echoes the emitted value", () => {
		const sync = emitUsageAlertsValue(
			startUsageAlertsValueSync(loaded),
			edited,
		);
		expect(receive(sync, edited).resetTo).toBeUndefined();
	});

	it("resets when the host passes something other than the emitted value", () => {
		const sync = emitUsageAlertsValue(
			startUsageAlertsValueSync(loaded),
			edited,
		);
		expect(receive(sync, other).resetTo).toBe(other);
	});

	it("treats a host value matching an uncontrolled emit as an echo", () => {
		const sync = emitUsageAlertsValue(
			startUsageAlertsValueSync(undefined),
			edited,
		);
		expect(receive(sync, edited).resetTo).toBeUndefined();
	});

	it("does not reset when the host stops passing a value", () => {
		const change = receive(startUsageAlertsValueSync(loaded), undefined);
		expect(change).toEqual({
			sync: { hostKey: undefined, emittedKey: undefined },
			resetTo: undefined,
		});
	});

	it("resets when the host passes the same value again after leaving it unset", () => {
		const unset = receive(startUsageAlertsValueSync(loaded), undefined).sync;
		expect(receive(unset, loaded).resetTo).toBe(loaded);
	});

	it("resets when the host re-passes its last echo after leaving value unset", () => {
		const emitted = emitUsageAlertsValue(
			startUsageAlertsValueSync(loaded),
			edited,
		);
		const echoed = receive(emitted, edited).sync;
		const unset = receive(echoed, undefined).sync;
		expect(receive(unset, edited).resetTo).toBe(edited);
	});

	it("still treats the first edit made while value is unset as an echo", () => {
		const unset = receive(startUsageAlertsValueSync(loaded), undefined).sync;
		const emitted = emitUsageAlertsValue(unset, edited);
		expect(receive(emitted, edited).resetTo).toBeUndefined();
	});
});

it("recognizes an echo only once, even if another customer has identical channels", () => {
	const emitted = emitUsageAlertsValue(
		startUsageAlertsValueSync(other),
		loaded,
	);
	const echoed = receive(emitted, loaded);
	expect(echoed.resetTo).toBeUndefined();
	const switched = receive(echoed.sync, other);
	expect(receive(switched.sync, loaded).resetTo).toBe(loaded);
});
