import { useCallback, useEffect, useState } from "react";

import type { Handshake } from "../../../lib/connector";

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

export const readDraft = (store: DraftStore, scope: string): string =>
	store.getItem(slot(scope)) ?? "";

export const writeDraft = (
	store: DraftStore,
	scope: string,
	sql: string,
): void => {
	if (sql === "") {
		store.removeItem(slot(scope));
		return;
	}
	store.setItem(slot(scope), sql);
};

/** How long a pause counts as "stopped typing" before the draft is stored. */
const WRITE_DELAY_MS = 400;

export const useSqlDraft = (
	scope: string,
): { sql: string; setSql: (next: string) => void } => {
	const [sql, setSql] = useState(() => readDraft(window.localStorage, scope));

	// Storing on every keystroke would be a synchronous write per character.
	useEffect(() => {
		const timer = window.setTimeout(() => {
			writeDraft(window.localStorage, scope, sql);
		}, WRITE_DELAY_MS);
		return () => window.clearTimeout(timer);
	}, [sql, scope]);

	return { sql, setSql: useCallback((next: string) => setSql(next), []) };
};
