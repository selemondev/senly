import { defineEnv, env } from "@senly/provider";
import { z } from "zod";

import { defineSmsAdapter } from "../adapter.js";
import { httpSender } from "../http.js";
import { digest } from "../registry.js";
import { lookup, verifier } from "./delivery.js";
import { submission } from "./submission.js";

const config = defineEnv({
	token: env.secret("MOBILESASA_TOKEN", {
		accepts: (value) => /^[!-~]+$/.test(value),
		errorMessage:
			"Set the Mobile Sasa API token without the Bearer prefix or whitespace.",
	}),
	webhookSecret: {
		...env.secret("MOBILESASA_WEBHOOK_SECRET", {
			accepts: (value) => /^\S+$/.test(value),
			errorMessage: "Set the webhook secret from Mobile Sasa Settings.",
		}),
		optional: true,
	},
});

export const mobileSasa = defineSmsAdapter({
	id: "mobilesasa",
	config,
	options: z.strictObject({
		from: z
			.string()
			.trim()
			.regex(
				/^[a-zA-Z0-9]{1,11}$/,
				"Use your approved Mobile Sasa sender ID of up to 11 letters or digits.",
			),
	}),
	create({ config: { token, webhookSecret }, options: { from }, callbackUrl }) {
		if (webhookSecret && callbackUrl.length > 255)
			throw new TypeError(
				"Mobile Sasa accepts callback URLs of up to 255 characters.",
			);
		const headers = {
			Authorization: "Bearer " + token,
			Accept: "application/json",
			"Content-Type": "application/json",
		};
		return {
			accountScope: digest(token),
			send: httpSender(
				"https://api.mobilesasa.com/v2/send/message",
				({ to, text, id, attemptId }) => ({
					headers,
					body: JSON.stringify({
						senderID: from,
						phone: to,
						message: text,
						trackingId: id + "." + attemptId,
						...(webhookSecret && { callbackUrl }),
					}),
				}),
				submission,
				[422],
			),
			getDelivery: lookup(headers),
			...(webhookSecret && {
				verifyWebhook: verifier(webhookSecret, callbackUrl),
			}),
		};
	},
});
