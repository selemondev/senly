"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Actor, createActor, fromPromise, setup } from "xstate";

export type CopyState = "idle" | "copied" | "failed";

interface CopyMachineTypes {
	events: { type: "COPY"; text: string };
}

export const copyMachine = setup({
	// SAFETY: XState's `setup` reads `types` solely at the type level as a phantom type carrier.
	types: {} as CopyMachineTypes,
	actors: {
		writeClipboard: fromPromise<void, string>(({ input }) =>
			navigator.clipboard.writeText(input),
		),
	},
	delays: { reset: 2000 },
}).createMachine({
	id: "copy",
	initial: "idle",
	states: {
		idle: { on: { COPY: "copying" } },
		copying: {
			invoke: {
				src: "writeClipboard",
				input: ({ event }) => event.text,
				onDone: "copied",
				onError: "failed",
			},
		},
		copied: { after: { reset: "idle" }, on: { COPY: "copying" } },
		failed: { after: { reset: "idle" }, on: { COPY: "copying" } },
	},
});

export function useCopyState(): [CopyState, (text: string) => void] {
	const [state, setState] = useState<CopyState>("idle");
	const actor = useRef<Actor<typeof copyMachine>>(null);

	useEffect(() => {
		const next = createActor(copyMachine);
		next.subscribe((snapshot) => {
			if (snapshot.value !== "copying") setState(snapshot.value);
		});
		next.start();
		actor.current = next;
		return () => {
			next.stop();
			actor.current = null;
		};
	}, []);

	const copy = useCallback((text: string) => {
		actor.current?.send({ type: "COPY", text });
	}, []);

	return [state, copy];
}
