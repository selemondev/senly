import type { Session, User } from "better-auth";

/**
 * The slice of a Better Auth instance the plugin consumes. Declared shallowly
 * because referencing the real `Auth["api"]` makes tsc run out of memory.
 */
export type BetterAuthLike = {
	api: {
		getSession(input: { headers: Headers }): Promise<BetterAuthSession | null>;
	};
};

export type BetterAuthUser = User;

/**
 * The resolved `{ session, user }` payload. Not derived from
 * `Auth["api"]["getSession"]`: resolving that generic exhausts tsc's memory.
 */
export type BetterAuthSession = {
	session: Session;
	user: User;
};

export type BetterAuthPluginOptions = {
	/** The application's Better Auth instance. Auth flows stay in Better Auth. */
	auth: BetterAuthLike;
	/**
	 * Value stored in `customer_auth_links.auth_provider`, allowing several
	 * auth bridges to coexist on the same table.
	 * @default "better-auth"
	 */
	provider?: string | undefined;
	/**
	 * Create a Senly customer the first time an authenticated subject is seen.
	 * @default true
	 */
	autoCreateCustomer?: boolean | undefined;
	/**
	 * Shared secret required (as the `x-senly-auth-signature` header) on the
	 * inbound webhook receivers (`subject-deleted`, `subject-updated`). When
	 * omitted, the receivers reject all requests — set it to enable
	 * auth-side cleanup and profile sync.
	 */
	webhookSecret?: string | undefined;
	/**
	 * Reconcile the linked customer's email/name from the auth session on
	 * every resolve, and via the `subject-updated` webhook. Better Auth is
	 * the source of truth for identity, so drift is corrected immediately;
	 * each correction emits `better_auth.customer_synced`.
	 * @default true
	 */
	syncProfile?: boolean | undefined;
};

/** A row in the plugin-owned `customer_auth_links` bridge table. */
export type CustomerAuthLink = {
	id: string;
	auth_provider: string;
	auth_subject_id: string;
	customer_id: string;
	organization_id: string | null;
	created_at: Date | string;
};
