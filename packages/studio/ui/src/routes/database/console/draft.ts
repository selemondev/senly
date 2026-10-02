import { useDebouncer } from "@tanstack/react-pacer";
import { useCallback, useEffect, useState } from "react";

import type { Handshake } from "../../../lib/connector";
import { readStored, removeStored, writeStored } from "./storage";

/** The Storage subset the draft uses, so a test can supply it. */
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Keys on app name and environment, not `client.id`, because the connector rotates its token every run. */
export const consoleScopeKey = (handshake: Handshake): string =>
	`${handshake.environment}:${handshake.appName}`;

const slot = (scope: string): string => `senly-studio.console.draft.${scope}`;

/** Returns "" when storage throws, because this runs during render. */
export const readDraft = (store: DraftStore, scope: string): string =>
	readStored(store, slot(scope)) ?? "";

/** False when the write failed; never throws, because it runs from a debounced timer. */
export const writeDraft = (
	store: DraftStore,
	scope: string,
	sql: string,
): boolean =>
	sql === ""
		? removeStored(store, slot(scope))
		: writeStored(store, slot(scope), sql);

/** A value kept with the scope it was read under, so no render can mix one app's value with another's scope. */
export type Scoped<T> = { scope: string; value: T };

/**
 * Re-reads when the scope changes, because re-pairing switches apps without a remount.
 * Returns `held` unchanged otherwise, so typing isn't overwritten.
 */
export const seedScoped = <T>(
	held: Scoped<T>,
	scope: string,
	read: (scope: string) => T,
): Scoped<T> => (held.scope === scope ? held : { scope, value: read(scope) });

const WRITE_DELAY_MS = 400;

export const useSqlDraft = (
	scope: string,
): { sql: string; setSql: (next: string) => void } => {
	const [held, setHeld] = useState<Scoped<string>>(() => ({
		scope,
		value: readDraft(window.localStorage, scope),
	}));

	// Re-seeded during render, not in an effect, so no commit pairs the old draft with the new scope.
	const draft = seedScoped(held, scope, (key) =>
		readDraft(window.localStorage, key),
	);
	if (draft !== held) setHeld(draft);

	// Debounced to avoid a storage write per keystroke; unmount flushes so the last keystrokes are kept.
	const store = useDebouncer(
		(key: string, sql: string) => writeDraft(window.localStorage, key, sql),
		{ wait: WRITE_DELAY_MS, onUnmount: (pending) => pending.flush() },
	);
	// Declared before the write effect so a scope switch flushes the old app's draft first.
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
