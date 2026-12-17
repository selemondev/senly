import { serializeUsageAlerts, type UsageAlertsValue } from "./usage-alerts";

/** The host `value` UsageAlerts last received and the value it last emitted, as serialized keys. */
export type UsageAlertsValueSync = {
	readonly hostKey: string | undefined;
	readonly emittedKey: string | undefined;
};

/** `resetTo` is set when the host passed a value of its own rather than echoing an emitted one. */
export type UsageAlertsValueChange = {
	readonly sync: UsageAlertsValueSync;
	readonly resetTo: UsageAlertsValue | undefined;
};

/** Starts from the `value` UsageAlerts mounts with. */
export function startUsageAlertsValueSync(
	value: UsageAlertsValue | undefined,
): UsageAlertsValueSync {
	return {
		hostKey: value && serializeUsageAlerts(value),
		emittedKey: undefined,
	};
}

/** Records a value UsageAlerts emitted, whether or not the host controls `value`. */
export function emitUsageAlertsValue(
	sync: UsageAlertsValueSync,
	next: UsageAlertsValue,
): UsageAlertsValueSync {
	return { hostKey: sync.hostKey, emittedKey: serializeUsageAlerts(next) };
}

/** Returns null while the host's `value`, including leaving it unset, is unchanged. */
export function receiveUsageAlertsValue(
	sync: UsageAlertsValueSync,
	value: UsageAlertsValue | undefined,
): UsageAlertsValueChange | null {
	const hostKey = value && serializeUsageAlerts(value);
	if (hostKey === sync.hostKey) return null;
	return {
		sync: {
			hostKey,
			emittedKey: hostKey === undefined ? undefined : sync.emittedKey,
		},
		resetTo: hostKey === sync.emittedKey ? undefined : value,
	};
}
