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

export function useCopyState(): [CopyState, (text: string) => void] {
	const [state, setState] = useState<CopyState>("idle");
	const controller = useRef<CopyController | null>(null);

	useEffect(() => {
		const next = createCopyController(
			(text) => navigator.clipboard.writeText(text),
			setState,
		);
		controller.current = next;
		return () => {
			next.stop();
			controller.current = null;
		};
	}, []);

	const copy = useCallback((text: string) => {
		controller.current?.copy(text);
	}, []);

	return [state, copy];
}
