import { useDebouncer } from "@tanstack/react-pacer";
import { useCallback, useEffect, useState } from "react";

import type { Handshake } from "../../../lib/connector";
import { readStored, removeStored, writeStored } from "./storage";

export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const consoleScopeKey = (handshake: Handshake): string =>
	`${handshake.environment}:${handshake.appName}`;

const slot = (scope: string): string => `senly-studio.console.draft.${scope}`;

export const readDraft = (store: DraftStore, scope: string): string =>
	readStored(store, slot(scope)) ?? "";

export const writeDraft = (
	store: DraftStore,
	scope: string,
	sql: string,
): boolean =>
	sql === ""
		? removeStored(store, slot(scope))
		: writeStored(store, slot(scope), sql);

export type Scoped<T> = { scope: string; value: T };

export const seedScoped = <T>(
	held: Scoped<T>,
	scope: string,
	read: (scope: string) => T,
): Scoped<T> => (held.scope === scope ? held : { scope, value: read(scope) });

const WRITE_DELAY_MS = 400;

export type SqlDraft = {
	sql: string;
	setSql: (next: string) => void;
};

export const useSqlDraft = (scope: string): SqlDraft => {
	const [held, setHeld] = useState<Scoped<string>>(() => ({
		scope,
		value: readDraft(window.localStorage, scope),
	}));

	const draft = seedScoped(held, scope, (key) =>
		readDraft(window.localStorage, key),
	);
	if (draft !== held) setHeld(draft);

	const store = useDebouncer(
		(key: string, sql: string) => writeDraft(window.localStorage, key, sql),
		{ wait: WRITE_DELAY_MS, onUnmount: (pending) => pending.flush() },
	);
	useEffect(() => {
		store.flush();
	}, [draft.scope, store]);
	useEffect(() => {
		store.maybeExecute(draft.scope, draft.value);
	}, [draft.scope, draft.value, store]);

	return {
		sql: draft.value,
		setSql: useCallback((next: string) => {
			setHeld((current) => ({ scope: current.scope, value: next }));
		}, []),
	};
};
