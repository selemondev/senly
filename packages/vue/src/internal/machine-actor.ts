import { onBeforeUnmount, onMounted, type ShallowRef, shallowRef } from "vue";
import {
	type AnyStateMachine,
	createActor,
	type EmittedFrom,
	type EventFromLogic,
	type InputFrom,
	type SnapshotFrom,
} from "xstate";

export interface MachineActorHandle<TMachine extends AnyStateMachine> {
	snapshot: ShallowRef<SnapshotFrom<TMachine>>;
	send: (event: EventFromLogic<TMachine>) => void;
}

export function useMachineActor<TMachine extends AnyStateMachine>(
	machine: TMachine,
	input: InputFrom<TMachine>,
	onEmitted?: (event: EmittedFrom<TMachine>) => void,
): MachineActorHandle<TMachine> {
	const actor = createActor(machine, { input });
	const snapshot = shallowRef<SnapshotFrom<TMachine>>(actor.getSnapshot());
	actor.subscribe((next) => {
		snapshot.value = next;
	});
	if (onEmitted) actor.on("*", onEmitted);
	onMounted(() => actor.start());
	onBeforeUnmount(() => actor.stop());
	return { snapshot, send: actor.send };
}
