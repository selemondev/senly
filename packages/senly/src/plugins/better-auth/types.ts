import type { Session, User } from "better-auth";

/** The slice of a Better Auth instance the plugin uses; shallow because the full `Auth["api"]` type exhausts tsc memory. */
export type BetterAuthLike = {
	api: {
		getSession(input: { headers: Headers }): Promise<BetterAuthSession | null>;
	};
};

export type BetterAuthUser = User;

/** The resolved `{ session, user }`; hand-written because the `getSession` generic exhausts tsc memory. */
export type BetterAuthSession = {
	session: Session;
	user: User;
};

export type BetterAuthPluginOptions = {
	auth: BetterAuthLike;
	/** Provider name stored on each customer auth link. @default "better-auth" */
	provider?: string | undefined;
	autoCreateCustomer?: boolean | undefined;
	/** Required as `x-senly-auth-signature` on the `subject-deleted`/`subject-updated` webhooks; when unset they reject every request. */
	webhookSecret?: string | undefined;
	syncProfile?: boolean | undefined;
};

export type CustomerAuthLink = {
	id: string;
	auth_provider: string;
	auth_subject_id: string;
	customer_id: string;
	organization_id: string | null;
	created_at: Date | string;
};
