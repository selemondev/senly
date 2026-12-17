import { useSyncExternalStore } from "react";
import type { ReactElement } from "react";

import {
	formatListDate,
	formatRecordTime,
	formatStreamTime,
	listTimeTitle,
} from "../lib/domain-format";
import { watchClock } from "../lib/use-now";
import { EmptyCell } from "./cells";
import { TestClockBadge } from "./test-clock-badge";
import type { TestClockRef } from "./test-clock-badge";

const MINUTE_MS = 60_000;

const minuteListeners = new Set<() => void>();
let stopClock: (() => void) | null = null;

const subscribeMinute = (listener: () => void): (() => void) => {
	minuteListeners.add(listener);
	stopClock ??= watchClock(MINUTE_MS, () => {
		for (const notify of minuteListeners) notify();
	});
	return () => {
		minuteListeners.delete(listener);
		if (minuteListeners.size === 0) {
			stopClock?.();
			stopClock = null;
		}
	};
};

const currentMinute = (): number => Math.floor(Date.now() / MINUTE_MS);

export const TimeCell = ({
	iso,
	format = "datetime",
	prefix,
	testClock,
}: {
	iso: string | null;
	format?: "datetime" | "date";
	prefix?: string;
	testClock?: TestClockRef | null | undefined;
}): ReactElement => {
	useSyncExternalStore(subscribeMinute, currentMinute, currentMinute);
	if (iso === null) return <EmptyCell />;
	const text = format === "date" ? formatListDate(iso) : formatRecordTime(iso);
	return (
		<span className="domain-time">
			<time dateTime={iso} title={listTimeTitle(iso)}>
				{prefix === undefined ? text : `${prefix} ${text}`}
			</time>
			{testClock === null || testClock === undefined ? null : (
				<TestClockBadge {...testClock} />
			)}
		</span>
	);
};

export const StreamTimeCell = ({
	iso,
	testClock,
}: {
	iso: string | null;
	testClock?: TestClockRef | null | undefined;
}): ReactElement => {
	if (iso === null) return <EmptyCell />;
	return (
		<span className="domain-time">
			<time dateTime={iso} title={listTimeTitle(iso)}>
				{formatStreamTime(iso)}
			</time>
			{testClock === null || testClock === undefined ? null : (
				<TestClockBadge {...testClock} />
			)}
		</span>
	);
};
