import { defineEnv, env } from "@senly/provider";
import { z } from "zod";

import { defineSmsAdapter } from "../adapter.js";
import { httpSender } from "../http.js";
import { submission } from "./submission.js";

const config = defineEnv({
	username: env.required("AFRICAS_TALKING_USERNAME", {
		accepts: (value) => /^\S+$/.test(value),
		errorMessage:
			"Set the Africa's Talking application username or use sandbox.",
	}),
	apiKey: env.secret("AFRICAS_TALKING_API_KEY", {
		accepts: (value) => /^[!-~]+$/.test(value),
		errorMessage: "Set the Africa's Talking API key without whitespace.",
	}),
});

const options = z.strictObject({
	from: z.string().trim().min(1).optional(),
	enqueue: z.boolean().optional(),
});

export const africasTalking = defineSmsAdapter({
	id: "africas-talking",
	config,
	options,
	create({ config: { username, apiKey }, options: { from, enqueue } }) {
		const url =
			username === "sandbox"
				? "https://api.sandbox.africastalking.com/version1/messaging"
				: "https://api.africastalking.com/version1/messaging";
		const headers = { apiKey, Accept: "application/json" };
		return {
			accountScope: username,
			send: httpSender(
				url,
				({ to, text }) => {
					const body = new URLSearchParams({
						username,
						to,
						message: text,
						bulkSMSMode: "1",
					});
					if (from) body.set("from", from);
					if (enqueue !== undefined) body.set("enqueue", enqueue ? "1" : "0");
					return { body, headers };
				},
				submission,
			),
		};
	},
});
