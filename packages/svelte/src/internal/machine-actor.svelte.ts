import { onMount } from "svelte";
import {
	type AnyStateMachine,
	createActor,
	type EmittedFrom,
	type InputFrom,
	type SnapshotFrom,
} from "xstate";

export function useMachineActor<TMachine extends AnyStateMachine>(
	machine: TMachine,
	input: InputFrom<TMachine>,
	onEmitted?: (event: EmittedFrom<TMachine>) => void,
) {
	const actor = createActor(machine, { input });
	let snapshot = $state.raw<SnapshotFrom<TMachine>>(actor.getSnapshot());
	actor.subscribe((next) => {
		snapshot = next;
	});
	if (onEmitted) actor.on("*", onEmitted);
	onMount(() => {
		actor.start();
		return () => actor.stop();
	});
	return {
		get snapshot() {
			return snapshot;
		},
		send: actor.send,
	};
}
