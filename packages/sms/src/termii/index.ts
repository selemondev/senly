import { defineEnv, env } from "@senly/provider";
import { z } from "zod";

import { defineSmsAdapter } from "../adapter.js";
import { httpSender } from "../http.js";
import { digest } from "../registry.js";
import { lookup, submission } from "./response.js";

const config = defineEnv({
	baseURL: env.required("TERMII_BASE_URL", {
		accepts: (value) =>
			/^(?:https:\/\/)?api(?:\.[a-z0-9-]+)?\.termii\.com\/?$/i.test(value),
		errorMessage:
			"Set the API base URL from the Termii dashboard, such as https://api.ng.termii.com.",
	}),
	apiKey: env.secret("TERMII_API_KEY", {
		accepts: (value) => /^[!-~]+$/.test(value),
		errorMessage: "Set the Termii API key without whitespace.",
	}),
});

const options = z.strictObject({
	from: z
		.string()
		.trim()
		.regex(
			/^[a-zA-Z0-9]{3,11}$/,
			"Use a registered Termii sender ID of 3 to 11 letters or digits.",
		),
	channel: z.enum(["dnd", "generic"]).default("dnd"),
	type: z.enum(["plain", "unicode"]).default("plain"),
});

export const termii = defineSmsAdapter({
	id: "termii",
	config,
	options,
	create({ config: { baseURL, apiKey }, options: { from, channel, type } }) {
		const origin =
			"https://" +
			baseURL
				.toLowerCase()
				.replace(/^https:\/\//, "")
				.replace(/\/$/, "");
		const headers = {
			"Content-Type": "application/json",
			Accept: "application/json",
		};
		return {
			accountScope: digest(JSON.stringify([origin, apiKey])),
			send: httpSender(
				origin + "/api/sms/send",
				({ to, text }) => ({
					headers,
					body: JSON.stringify({
						api_key: apiKey,
						to: to.slice(1),
						from,
						sms: text,
						type,
						channel,
					}),
				}),
				submission,
			),
			getDelivery: lookup(origin, apiKey),
		};
	},
});
