import type { Session, User } from "better-auth";

/**
 * The slice of a Better Auth instance the plugin consumes. The `user` and
 * `session` data shapes are Better Auth's own exported types; only the
 * `getSession` callable is declared structurally. Referencing the real
 * `Auth["api"]` (better-auth's `InferAPI` machinery) makes tsc run out of
 * memory, so the instance contract stays shallow while the payload types
 * track the installed better-auth version. Any `betterAuth()` instance is
 * assignable.
 */
export type BetterAuthLike = {
	api: {
		getSession(input: { headers: Headers }): Promise<BetterAuthSession | null>;
	};
};

/** Better Auth's own user type. */
export type BetterAuthUser = User;

/**
 * The resolved session payload ({ session, user }), built from Better
 * Auth's exported types. Deliberately NOT derived via
 * `Awaited<ReturnType<Auth["api"]["getSession"]>>` — resolving that
 * conditional generic makes tsc consume gigabytes of memory.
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
