import type { Session, User } from "better-auth";

/** The slice of a Better Auth instance the plugin uses; shallow because the real `Auth["api"]` type makes tsc run out of memory. */
export type BetterAuthLike = {
	api: {
		getSession(input: { headers: Headers }): Promise<BetterAuthSession | null>;
	};
};

export type BetterAuthUser = User;

/** The resolved `{ session, user }`; not derived from `getSession` because that generic exhausts tsc's memory. */
export type BetterAuthSession = {
	session: Session;
	user: User;
};

export type BetterAuthPluginOptions = {
	/** The application's Better Auth instance. Auth flows stay in Better Auth. */
	auth: BetterAuthLike;
	/** Stored in `customer_auth_links.auth_provider` so several auth bridges can share the table. @default "better-auth" */
	provider?: string | undefined;
	/** Create a Senly customer the first time an authenticated subject is seen. @default true */
	autoCreateCustomer?: boolean | undefined;
	/** Required as `x-senly-auth-signature` on the `subject-deleted`/`subject-updated` webhooks; when unset they reject every request. */
	webhookSecret?: string | undefined;
	/** Copy the customer's email and name from Better Auth on each resolve and on `subject-updated`, emitting `better_auth.customer_synced`. @default true */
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
