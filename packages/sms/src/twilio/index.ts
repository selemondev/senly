import Twilio from "twilio";

import { defineSmsAdapter } from "../adapter.js";
import { config, options, messageSid } from "./catalog.js";
import { connect, type RequestScope } from "./client.js";
import { verifier, delivery, statusCallbackUrl } from "./delivery.js";
import { lookupError, submissionError } from "./errors.js";

export const twilio = defineSmsAdapter({
	id: "twilio",
	config,
	options,
	create({ config: { accountSid, authToken }, options, callbackUrl }) {
		const request = connect(accountSid, authToken);
		const { from, messagingServiceSid, validityPeriod, smartEncoding } =
			options;
		return {
			accountScope: accountSid,
			async send({ to, text, id, attemptId }, signal) {
				if (signal.aborted) return { type: "not_sent", reason: "canceled" };
				const context: RequestScope = { signal };
				try {
					const result = await request(context, (client) =>
						client.messages.create({
							to,
							body: text,
							statusCallback: statusCallbackUrl(callbackUrl, id, attemptId),
							...(from && { from }),
							...(messagingServiceSid && { messagingServiceSid }),
							...(validityPeriod !== undefined && { validityPeriod }),
							...(smartEncoding !== undefined && {
								smartEncoded: smartEncoding,
							}),
						}),
					);
					const sid = messageSid.safeParse(result.sid);
					if (!sid.success || result.accountSid !== accountSid)
						return submissionError(null);
					if (delivery(sid.data, result.status, result.errorCode)?.optedOut)
						return { type: "rejected", reason: "opted_out" };
					return { type: "accepted", providerMessageId: sid.data };
				} catch (error) {
					return submissionError(
						error instanceof Twilio.RestException ? error : null,
						context.retryAfterMs,
					);
				}
			},
			async getDelivery(id, signal) {
				if (signal.aborted)
					throw new DOMException("SMS lookup canceled.", "AbortError");
				messageSid.parse(id);
				try {
					const result = await request({ signal }, (client) =>
						client.messages(id).fetch(),
					);
					if (result.accountSid === accountSid && result.sid === id) {
						const record = delivery(
							result.sid,
							result.status,
							result.errorCode,
						);
						if (record) return record;
					}
				} catch (error) {
					if (signal.aborted)
						throw new DOMException("SMS lookup canceled.", "AbortError");
					if (!(error instanceof Twilio.RestException))
						return lookupError(null);
					if (error.status === 404) return null;
					return lookupError(error);
				}
				return lookupError();
			},
			verifyWebhook: verifier(accountSid, authToken, callbackUrl),
		};
	},
});
