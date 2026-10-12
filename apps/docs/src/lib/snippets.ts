import agents from "@snippets/agents.ts?raw";
import auth from "@snippets/auth.ts?raw";
import billing from "@snippets/billing.ts?raw";
import checkout from "@snippets/checkout.ts?raw";
import db from "@snippets/db.ts?raw";
import oneTime from "@snippets/one-time.ts?raw";
import seats from "@snippets/seats.ts?raw";
import subscriptions from "@snippets/subscriptions.ts?raw";
import reactCheckout from "@snippets/ui/react/checkout.tsx?raw";
import svelteCheckout from "@snippets/ui/svelte/Checkout.svelte?raw";
import vueCheckout from "@snippets/ui/vue/Checkout.vue?raw";
import usage from "@snippets/usage.ts?raw";

import type { Framework } from "@/components/landing/kit/framework";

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

/** The checkout page in each framework, with the file name the reader would save it as. */
export const uiCheckoutSnippets: Record<
	Framework,
	{ name: string; code: string }
> = {
	react: { name: "checkout.tsx", code: reactCheckout.trimEnd() },
	vue: { name: "Checkout.vue", code: vueCheckout.trimEnd() },
	svelte: { name: "Checkout.svelte", code: svelteCheckout.trimEnd() },
};
