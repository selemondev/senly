import { useDebouncer } from "@tanstack/react-pacer";
import { useCallback, useEffect, useState } from "react";

import type { Handshake } from "../../../lib/connector";
import { readStored, removeStored, writeStored } from "./storage";

/** The slice of `Storage` the draft needs, so a test can supply it. */
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Which app's draft this is. Deliberately not `client.id`: that is
 * `${port}:${token.slice(0, 8)}` and the connector rotates its token every
 * run, so keying on it would throw the draft away on every restart. The
 * app's name and environment survive a restart and still keep two projects
 * open in one browser apart.
 *
 * The console's history and saved queries key on this too, so the three
 * agree on what "this app's console" means.
 */
export const consoleScopeKey = (handshake: Handshake): string =>
	`${handshake.environment}:${handshake.appName}`;

const slot = (scope: string): string => `senly-studio.console.draft.${scope}`;

/**
 * An origin that refuses the API throws from `getItem` too, and this read
 * runs during a render — an empty editor is the only answer that leaves the
 * console on screen.
 */
export const readDraft = (store: DraftStore, scope: string): string =>
	readStored(store, slot(scope)) ?? "";

/**
 * `false` when the draft did not reach storage. Nothing here retries or
 * escalates: the text the reader is typing lives in React state, and this
 * is called from a debounced timer where a throw would be uncaught.
 */
export const writeDraft = (
	store: DraftStore,
	scope: string,
	sql: string,
): boolean =>
	sql === ""
		? removeStored(store, slot(scope))
		: writeStored(store, slot(scope), sql);

/**
 * A value a page holds on one app's behalf, carried together with the scope
 * it was read under. The pair is one object because that is the invariant
 * every writer below depends on: there is no render in which the scope has
 * moved on and the value has not.
 */
export type Scoped<T> = { scope: string; value: T };

/**
 * The scoped value a render must use, given what the page is holding.
 *
 * `SessionProvider` re-pairs without a reload, and neither the connection
 * provider nor the router outlet is keyed by pairing, so a mounted console
 * can watch `scope` flip to another app underneath it. Seeding once at
 * mount would leave the old app's value beside the new app's key, and the
 * debounced writer would then file one app's SQL under the other's slot.
 *
 * Returns the held object unchanged when the scope has not moved, so a
 * reader mid-typing does not re-seed over their own text.
 */
export const seedScoped = <T>(
	held: Scoped<T>,
	scope: string,
	read: (scope: string) => T,
): Scoped<T> => (held.scope === scope ? held : { scope, value: read(scope) });

/** How long a pause counts as "stopped typing" before the draft is stored. */
const WRITE_DELAY_MS = 400;

export const useSqlDraft = (
	scope: string,
): { sql: string; setSql: (next: string) => void } => {
	const [held, setHeld] = useState<Scoped<string>>(() => ({
		scope,
		value: readDraft(window.localStorage, scope),
	}));

	// Re-seeded during the render, not in an effect: React discards this
	// render and re-renders before committing, so the effect below never
	// runs for a pair that mixes the old draft with the new app's scope.
	// An effect would commit exactly that pair for one render, and 400ms
	// is long enough for the write to land in the wrong slot.
	const draft = seedScoped(held, scope, (key) =>
		readDraft(window.localStorage, key),
	);
	if (draft !== held) setHeld(draft);

	// Storing on every keystroke would be a synchronous write per character.
	// Both arguments come off `draft`, so the text and the slot it is filed
	// under are always the same render's. Leaving the console or switching
	// app stores the text still waiting, under the slot it was typed for,
	// so the last keystrokes before navigating away are kept.
	const store = useDebouncer(
		(key: string, sql: string) => writeDraft(window.localStorage, key, sql),
		{ wait: WRITE_DELAY_MS, onUnmount: (pending) => pending.flush() },
	);
	// Declared before the write below, so a switched scope flushes the old
	// app's pair before the new pair replaces it.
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
