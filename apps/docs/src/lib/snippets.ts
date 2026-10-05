import agents from "@snippets/agents.ts?raw";
import auth from "@snippets/auth.ts?raw";
import billing from "@snippets/billing.ts?raw";
import checkout from "@snippets/checkout.ts?raw";
import db from "@snippets/db.ts?raw";
import oneTime from "@snippets/one-time.ts?raw";
import seats from "@snippets/seats.ts?raw";
import subscriptions from "@snippets/subscriptions.ts?raw";
import usage from "@snippets/usage.ts?raw";

export const snippets = {
	agents: agents.trimEnd(),
	auth: auth.trimEnd(),
	billing: billing.trimEnd(),
	checkout: checkout.trimEnd(),
	db: db.trimEnd(),
	oneTime: oneTime.trimEnd(),
	seats: seats.trimEnd(),
	subscriptions: subscriptions.trimEnd(),
	usage: usage.trimEnd(),
} as const;
