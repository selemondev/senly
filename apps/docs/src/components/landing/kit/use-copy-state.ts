"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type CopyState = "idle" | "copied" | "failed";
export type CopyMachineValue = CopyState | "copying";

const RESET_MS = 2000;

export interface CopyController {
	copy(text: string): void;
	stop(): void;
	getSnapshot(): { status: "active" | "stopped"; value: CopyMachineValue };
}

export function createCopyController(
	writeClipboard: (text: string) => Promise<void>,
	onChange?: (state: CopyState) => void,
): CopyController {
	let value: CopyMachineValue = "idle";
	let status: "active" | "stopped" = "active";
	let timer: ReturnType<typeof setTimeout> | undefined;

	function clearTimer() {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	}

	function transition(next: CopyState) {
		value = next;
		onChange?.(next);
	}

	return {
		copy(text: string) {
			if (status === "stopped" || value === "copying") return;
			clearTimer();
			value = "copying";
			void writeClipboard(text).then(
				() => {
					if (status === "stopped") return;
					transition("copied");
					timer = setTimeout(() => {
						timer = undefined;
						if (status === "active") transition("idle");
					}, RESET_MS);
				},
				() => {
					if (status === "stopped") return;
					transition("failed");
					timer = setTimeout(() => {
						timer = undefined;
						if (status === "active") transition("idle");
					}, RESET_MS);
				},
			);
		},
		stop() {
			status = "stopped";
			clearTimer();
		},
		getSnapshot() {
			return { status, value };
		},
	};
}

export function useCopyState({ persistFailure = false } = {}): [
	CopyState | "initializing",
	(text: string) => void,
	() => void,
] {
	const [state, setState] = useState<CopyState | "initializing">(
		"initializing",
	);
	const controller = useRef<CopyController | null>(null);

	useEffect(() => {
		const next = createCopyController(
			async (text) => navigator.clipboard.writeText(text),
			(value) =>
				setState((previous) =>
					persistFailure && previous === "failed" && value === "idle"
						? previous
						: value,
				),
		);
		controller.current = next;
		setState("idle");
		return () => {
			next.stop();
			controller.current = null;
		};
	}, [persistFailure]);

	const copy = useCallback((text: string) => {
		controller.current?.copy(text);
	}, []);

	return [state, copy, () => setState("idle")];
}
