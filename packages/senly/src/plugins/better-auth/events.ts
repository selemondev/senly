import * as z from "zod";

import { defineSenlyEvents } from "@/core/plugins";

export const betterAuthEvents = defineSenlyEvents({
	customerLinked: {
		name: "better_auth.customer_linked",
		webhook: true,
		schema: z.object({
			customer_id: z.string(),
			auth_provider: z.string(),
			auth_subject_id: z.string(),
			auto_created: z.boolean(),
		}),
	},
	subjectUnlinked: {
		name: "better_auth.subject_unlinked",
		webhook: true,
		schema: z.object({
			customer_id: z.string(),
			auth_provider: z.string(),
			auth_subject_id: z.string(),
		}),
	},
	customerSynced: {
		name: "better_auth.customer_synced",
		webhook: true,
		schema: z.object({
			customer_id: z.string(),
			auth_provider: z.string(),
			auth_subject_id: z.string(),
			changed_fields: z.array(z.string()),
		}),
	},
});
