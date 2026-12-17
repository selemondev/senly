import nodemailer from "nodemailer";

import type {
	EmailAdapter,
	EmailAdapterOptions,
	SendResult,
} from "../index.js";
import { SenlyError } from "../index.js";
import {
	createEmailAdapterError,
	normalizeSendParams,
	readErrorNumber,
	readErrorString,
	serializeEmailRecipients,
	validateEmailAdapterOptions,
	validateEmailField,
} from "../utils.js";

const PERMANENT_NODEMAILER_CODES = new Set([
	"EAUTH",
	"ENOAUTH",
	"ECONFIG",
	"EENVELOPE",
	"EMESSAGE",
	"EREQUIRETLS",
]);

const isRetryableSmtpError = (cause: unknown): boolean => {
	const responseCode = readErrorNumber(cause, "responseCode");
	if (responseCode !== undefined && responseCode >= 400) {
		return responseCode < 500;
	}
	const code = readErrorString(cause, "code");
	return !(code !== undefined && PERMANENT_NODEMAILER_CODES.has(code));
};

export interface NodemailerAdapterOptions extends EmailAdapterOptions {
	host: string;
	port: number;
	secure?: boolean;
	auth: {
		user: string;
		pass: string;
	};
}

export const nodemailerAdapter = (
	options: NodemailerAdapterOptions,
): EmailAdapter => {
	validateEmailAdapterOptions("Nodemailer", options);
	validateEmailField("Nodemailer", "host", options.host);
	validateEmailField("Nodemailer", "auth.user", options.auth?.user);
	validateEmailField("Nodemailer", "auth.pass", options.auth?.pass);
	if (
		!Number.isInteger(options.port) ||
		options.port < 1 ||
		options.port > 65_535
	) {
		throw new SenlyError("Nodemailer email adapter requires a valid port");
	}

	const transporter = nodemailer.createTransport({
		host: options.host,
		port: options.port,
		secure: options.secure ?? options.port === 465,
		auth: options.auth,
	});

	return {
		provider: "nodemailer",
		brand: options.brand,
		async send(message): Promise<SendResult> {
			try {
				const params = normalizeSendParams("Nodemailer", message);
				const info = await transporter.sendMail({
					from: options.from,
					to: params.to.join(", "),
					subject: params.subject,
					html: params.html,
					text: params.text,
					replyTo:
						params.replyTo ?? options.replyTo ?? options.brand?.supportEmail,
					cc: serializeEmailRecipients(params.cc),
					bcc: serializeEmailRecipients(params.bcc),
				});
				const accepted = Array.isArray(info.accepted)
					? info.accepted.map(String)
					: params.to;
				const rejected = Array.isArray(info.rejected)
					? info.rejected.map(String)
					: undefined;

				return {
					id: info.messageId || undefined,
					provider: "nodemailer",
					accepted,
					rejected: rejected?.length ? rejected : undefined,
				};
			} catch (error) {
				return createEmailAdapterError(
					"nodemailer",
					error,
					isRetryableSmtpError(error),
					(readErrorNumber(error, "responseCode") ?? 0) < 400 &&
						readErrorString(error, "command") !== "CONN",
				);
			}
		},
	};
};
