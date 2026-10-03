import auth from "@snippets/auth.ts?raw";
import billing from "@snippets/billing.ts?raw";
import checkout from "@snippets/checkout.ts?raw";
import db from "@snippets/db.ts?raw";
import schema from "@snippets/schema.ts?raw";
import webhook from "@snippets/webhook.ts?raw";

export const snippets = {
	auth: auth.trimEnd(),
	billing: billing.trimEnd(),
	checkout: checkout.trimEnd(),
	db: db.trimEnd(),
	schema: schema.trimEnd(),
	webhook: webhook.trimEnd(),
} as const;

export type SnippetName = keyof typeof snippets;
