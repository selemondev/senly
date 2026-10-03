"use client";

import {
	Alignment,
	Fit,
	Layout,
	Rive,
	RuntimeLoader,
	useRive,
	type StateMachineInput,
} from "@rive-app/react-canvas";
import { useEffect, useRef, useState } from "react";

import { PLUGIN_IDS, type PluginId } from "./plugins-model";

const STATE_MACHINE = "State Machine 1";
const SETTLE_MS = 600;

// The hub's .riv drives tiles through boolean state machine inputs; it has no data binding.
Rive.suppressDeprecationWarnings = ["state-machine-inputs"];
RuntimeLoader.setWasmUrl("/rive/rive.wasm");
RuntimeLoader.setWasmFallbackUrl(null);

export default function PluginsRive({
	enabled,
	playing,
	onReady,
	onError,
}: {
	enabled: ReadonlySet<PluginId>;
	playing: boolean;
	onReady: () => void;
	onError: () => void;
}) {
	const [inputs, setInputs] = useState<Map<string, StateMachineInput>>();
	const [settled, setSettled] = useState(false);
	const onReadyRef = useRef(onReady);
	onReadyRef.current = onReady;

	const { rive, RiveComponent } = useRive({
		src: "/rive/plugins-hub.riv",
		artboard: "Plugins Hub",
		stateMachine: STATE_MACHINE,
		autoplay: false,
		layout: new Layout({ fit: Fit.Contain, alignment: Alignment.Center }),
		onLoadError: onError,
	});

	useEffect(() => {
		if (!rive) return;
		setInputs(
			new Map(
				(rive.stateMachineInputs(STATE_MACHINE) ?? []).map((input) => [
					input.name,
					input,
				]),
			),
		);
	}, [rive]);

	useEffect(() => {
		if (!inputs) return;
		for (const id of PLUGIN_IDS) {
			const input = inputs.get(id);
			if (input) input.value = enabled.has(id);
		}
	}, [inputs, enabled]);

	useEffect(() => {
		if (!rive || !inputs) return;
		if (playing) rive.play(STATE_MACHINE);
		else rive.pause(STATE_MACHINE);
	}, [rive, inputs, playing]);

	useEffect(() => {
		if (settled || !inputs || !playing) return;
		const timer = window.setTimeout(() => {
			setSettled(true);
			onReadyRef.current();
		}, SETTLE_MS);
		return () => window.clearTimeout(timer);
	}, [settled, inputs, playing]);

	return <RiveComponent aria-hidden="true" className="size-full" />;
}
