import { useActorRef, useSelector } from "@xstate/react";
import { useLayoutEffect } from "react";

import type { Handshake } from "../lib/connector";
import {
	connectionInput,
	connectionMachine,
	connectionState,
	handshakeEvent,
} from "./connection-machine";
import type { ConnectionState, HandshakeResult } from "./connection-machine";

export type Connection = {
	state: ConnectionState;
	handshake: Handshake | null;
	error: Error | null;
	at: number | null;
};

export const useConnection = (result: HandshakeResult): Connection => {
	const actor = useActorRef(connectionMachine, {
		input: connectionInput(result),
	});
	const snapshot = useSelector(actor, (current) => current);
	const { data, error, dataUpdatedAt, errorUpdatedAt } = result;

	useLayoutEffect(() => {
		const event = handshakeEvent({
			data,
			error,
			dataUpdatedAt,
			errorUpdatedAt,
		});
		if (event !== null) actor.send(event);
	}, [actor, data, error, dataUpdatedAt, errorUpdatedAt]);

	const { context } = snapshot;
	return {
		state: connectionState(snapshot),
		handshake: context.handshake,
		error: context.error,
		at: context.at,
	};
};
