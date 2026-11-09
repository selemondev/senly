import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type Actor,
	type AnyStateMachine,
	createActor,
	type EmittedFrom,
	type EventFromLogic,
	type InputFrom,
	type SnapshotFrom,
} from "xstate";

export function useMachineActor<TMachine extends AnyStateMachine>(
	machine: TMachine,
	input: (previous: SnapshotFrom<TMachine> | undefined) => InputFrom<TMachine>,
	onEmitted?: (event: EmittedFrom<TMachine>) => void,
) {
	const [initial] = useState(() =>
		createActor(machine, { input: input(undefined) }),
	);
	const actorRef = useRef<Actor<TMachine>>(initial);
	const stopped = useRef(false);
	const [snapshot, setSnapshot] = useState<SnapshotFrom<TMachine>>(() =>
		initial.getSnapshot(),
	);
	const latest = useRef({ input, onEmitted });
	useLayoutEffect(() => {
		latest.current = { input, onEmitted };
	});

	useLayoutEffect(() => {
		if (stopped.current) {
			actorRef.current = createActor(machine, {
				input: latest.current.input(actorRef.current.getSnapshot()),
			});
			stopped.current = false;
		}
		const actor = actorRef.current;
		const subscription = actor.subscribe(setSnapshot);
		const listener = actor.on("*", (event) =>
			latest.current.onEmitted?.(event),
		);
		actor.start();
		return () => {
			subscription.unsubscribe();
			listener.unsubscribe();
			actor.stop();
			stopped.current = true;
		};
	}, [machine]);

	const send = useCallback(
		(event: EventFromLogic<TMachine>) => actorRef.current.send(event),
		[],
	);
	return [snapshot, send] as const;
}
