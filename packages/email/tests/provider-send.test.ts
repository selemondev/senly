import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createTcpServer } from "node:net";
import type { AddressInfo, Server as TcpServer, Socket } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { awsSesAdapter } from "../src/aws-ses-adapter/index.js";
import { inboundAdapter } from "../src/inbound-adapter/index.js";
import { EmailDeliveryError } from "../src/index.js";
import type { EmailAdapter } from "../src/index.js";
import { mailerSendAdapter } from "../src/mailersend-adapter/index.js";
import { nodemailerAdapter } from "../src/nodemailer-adapter/index.js";
import { postmarkAdapter } from "../src/postmark-adapter/index.js";
import { resendAdapter } from "../src/resend-adapter/index.js";
import { sendgridAdapter } from "../src/sendgrid-adapter/index.js";
import type { SendGridClient } from "../src/sendgrid-adapter/index.js";

interface Captured {
	method: string;
	path: string;
	headers: IncomingMessage["headers"];
	body: unknown;
}

interface Reply {
	status: number;
	headers?: Record<string, string>;
	body: unknown;
}

interface FakeHttpProvider {
	url: string;
	requests: Captured[];
	respondWith: (reply: Reply) => void;
	stop: () => Promise<void>;
}

const startHttpProvider = async (): Promise<FakeHttpProvider> => {
	const requests: Captured[] = [];
	let reply: Reply = { status: 500, body: { message: "no reply set" } };
	const server = createHttpServer(
		(request: IncomingMessage, response: ServerResponse) => {
			const chunks: Buffer[] = [];
			request.on("data", (chunk: Buffer) => chunks.push(chunk));
			request.on("end", () => {
				const raw = Buffer.concat(chunks).toString("utf8");
				requests.push({
					method: request.method ?? "",
					path: request.url ?? "",
					headers: request.headers,
					body: raw ? JSON.parse(raw) : undefined,
				});
				response.writeHead(reply.status, {
					"content-type": "application/json",
					...reply.headers,
				});
				response.end(JSON.stringify(reply.body));
			});
		},
	);
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	// SAFETY: listen(0, host) binds a TCP address, never a pipe path.
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		respondWith: (next) => {
			reply = next;
		},
		stop: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
};

const message = {
	to: ["ada@example.test", "grace@example.test"],
	cc: ["cc-one@example.test", "cc-two@example.test"],
	bcc: ["bcc-one@example.test", "bcc-two@example.test"],
	replyTo: "reply@example.test",
	subject: "Invoice INV-0042",
	html: "<p>Invoice <strong>INV-0042</strong> is due</p>",
	text: "Invoice INV-0042 is due",
} as const;

const baseOptions = { from: "Billing <billing@example.test>" };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	while (cleanups.length > 0) await cleanups.pop()?.();
});

const provider = async (): Promise<FakeHttpProvider> => {
	const fake = await startHttpProvider();
	cleanups.push(fake.stop);
	return fake;
};

const redirectFetchTo = (fake: FakeHttpProvider): void => {
	const realFetch = globalThis.fetch;
	const redirected = (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const original = new URL(
			input instanceof Request ? input.url : input.toString(),
		);
		const target = `${fake.url}${original.pathname}${original.search}`;
		const outgoing = new Request(
			target,
			input instanceof Request ? input : init,
		);
		outgoing.headers.set("x-original-host", original.host);
		return realFetch(outgoing);
	};
	globalThis.fetch = Object.assign(redirected, {
		preconnect: realFetch.preconnect,
	});
	cleanups.push(() => {
		globalThis.fetch = realFetch;
	});
};

const setEnv = (name: string, value: string): void => {
	const previous = process.env[name];
	process.env[name] = value;
	cleanups.push(() => {
		if (previous === undefined) delete process.env[name];
		else process.env[name] = previous;
	});
};

const rejection = async (
	adapter: EmailAdapter,
): Promise<EmailDeliveryError> => {
	const outcome = await adapter.send(message).then(
		() => null,
		(error: Error) => error,
	);
	if (!(outcome instanceof EmailDeliveryError)) {
		throw new Error("the send did not fail with an EmailDeliveryError", {
			cause: outcome,
		});
	}
	return outcome;
};

describe("Postmark adapter against a fake Postmark API", () => {
	it("sends the full message and returns the Postmark message id", async () => {
		const fake = await provider();
		redirectFetchTo(fake);
		fake.respondWith({
			status: 200,
			body: {
				To: "ada@example.test",
				SubmittedAt: "2026-01-01T00:00:00Z",
				MessageID: "pm-message-1",
				ErrorCode: 0,
				Message: "OK",
			},
		});

		const result = await postmarkAdapter({
			...baseOptions,
			serverToken: "pm-token",
		}).send(message);

		expect(result).toEqual({
			id: "pm-message-1",
			provider: "postmark",
			accepted: message.to,
		});
		expect(fake.requests).toHaveLength(1);
		const [request] = fake.requests;
		expect(request?.method).toBe("POST");
		expect(request?.path).toBe("/email");
		expect(request?.headers["x-postmark-server-token"]).toBe("pm-token");
		expect(request?.headers["x-original-host"]).toBe("api.postmarkapp.com");
		expect(request?.body).toEqual({
			From: "Billing <billing@example.test>",
			To: "ada@example.test, grace@example.test",
			Cc: "cc-one@example.test, cc-two@example.test",
			Bcc: "bcc-one@example.test, bcc-two@example.test",
			ReplyTo: "reply@example.test",
			Subject: "Invoice INV-0042",
			HtmlBody: message.html,
			TextBody: message.text,
			MessageStream: "outbound",
		});
	});

	it("turns a Postmark error into a delivery error named postmark", async () => {
		const fake = await provider();
		redirectFetchTo(fake);
		fake.respondWith({
			status: 422,
			body: { ErrorCode: 300, Message: "Invalid email request" },
		});

		const error = await rejection(
			postmarkAdapter({ ...baseOptions, serverToken: "pm-token" }),
		);

		expect(error).toMatchObject({
			provider: "postmark",
			message: "Invalid email request",
		});
	});
});

describe("MailerSend adapter against a fake MailerSend API", () => {
	it("sends the full message and returns the MailerSend message id", async () => {
		const fake = await provider();
		redirectFetchTo(fake);
		fake.respondWith({
			status: 202,
			headers: { "x-message-id": "ms-message-1" },
			body: {},
		});

		const result = await mailerSendAdapter({
			...baseOptions,
			apiKey: "ms-key",
		}).send(message);

		expect(result).toEqual({
			id: "ms-message-1",
			provider: "mailersend",
			accepted: message.to,
		});
		expect(fake.requests).toHaveLength(1);
		const [request] = fake.requests;
		expect(request?.method).toBe("POST");
		expect(request?.path).toBe("/v1/email");
		expect(request?.headers.authorization).toBe("Bearer ms-key");
		expect(request?.headers["x-original-host"]).toBe("api.mailersend.com");
		expect(request?.body).toEqual({
			from: { email: "billing@example.test", name: "Billing" },
			to: [{ email: "ada@example.test" }, { email: "grace@example.test" }],
			cc: [{ email: "cc-one@example.test" }, { email: "cc-two@example.test" }],
			bcc: [
				{ email: "bcc-one@example.test" },
				{ email: "bcc-two@example.test" },
			],
			reply_to: { email: "reply@example.test" },
			subject: "Invoice INV-0042",
			html: message.html,
			text: message.text,
		});
	});

	it("turns a MailerSend error into a delivery error named mailersend", async () => {
		const fake = await provider();
		redirectFetchTo(fake);
		fake.respondWith({
			status: 422,
			body: { message: "The from.email must be verified" },
		});

		const error = await rejection(
			mailerSendAdapter({ ...baseOptions, apiKey: "ms-key" }),
		);

		expect(error).toMatchObject({ provider: "mailersend" });
	});
});

describe("Inbound adapter against a fake Inbound API", () => {
	it("sends the full message and returns the Inbound message id", async () => {
		const fake = await provider();
		fake.respondWith({ status: 200, body: { id: "in-message-1" } });

		const result = await inboundAdapter({
			...baseOptions,
			apiKey: "in-key",
			clientOptions: { baseURL: fake.url },
		}).send(message);

		expect(result).toEqual({
			id: "in-message-1",
			provider: "inbound",
			accepted: message.to,
		});
		expect(fake.requests).toHaveLength(1);
		const [request] = fake.requests;
		expect(request?.method).toBe("POST");
		expect(request?.headers.authorization).toBe("Bearer in-key");
		expect(request?.body).toEqual({
			from: "Billing <billing@example.test>",
			to: message.to,
			cc: message.cc,
			bcc: message.bcc,
			reply_to: "reply@example.test",
			subject: "Invoice INV-0042",
			html: message.html,
			text: message.text,
		});
	});

	it("turns an Inbound error into a delivery error named inbound", async () => {
		const fake = await provider();
		fake.respondWith({ status: 400, body: { error: "Domain not verified" } });

		const error = await rejection(
			inboundAdapter({
				...baseOptions,
				apiKey: "in-key",
				clientOptions: { baseURL: fake.url },
			}),
		);

		expect(error).toMatchObject({ provider: "inbound" });
		expect(error.message).toContain("Domain not verified");
	});
});

describe("AWS SES adapter against a fake SES API", () => {
	const sesAdapter = () =>
		awsSesAdapter({
			...baseOptions,
			region: "us-east-1",
			credentials: { accessKeyId: "AKIATEST", secretAccessKey: "secret" },
			configurationSetName: "billing-set",
		});

	it("sends the full message and returns the SES message id", async () => {
		const fake = await provider();
		setEnv("AWS_ENDPOINT_URL_SESV2", fake.url);
		fake.respondWith({ status: 200, body: { MessageId: "ses-message-1" } });

		const result = await sesAdapter().send(message);

		expect(result).toEqual({
			id: "ses-message-1",
			provider: "aws-ses",
			accepted: message.to,
		});
		expect(fake.requests).toHaveLength(1);
		const [request] = fake.requests;
		expect(request?.method).toBe("POST");
		expect(request?.path).toBe("/v2/email/outbound-emails");
		expect(String(request?.headers.authorization)).toContain(
			"Credential=AKIATEST/",
		);
		expect(request?.body).toEqual({
			FromEmailAddress: "Billing <billing@example.test>",
			Destination: {
				ToAddresses: message.to,
				CcAddresses: message.cc,
				BccAddresses: message.bcc,
			},
			ReplyToAddresses: ["reply@example.test"],
			ConfigurationSetName: "billing-set",
			Content: {
				Simple: {
					Subject: { Data: "Invoice INV-0042", Charset: "UTF-8" },
					Body: {
						Html: { Data: message.html, Charset: "UTF-8" },
						Text: { Data: message.text, Charset: "UTF-8" },
					},
				},
			},
		});
	});

	it("turns an SES error into a delivery error named aws-ses", async () => {
		const fake = await provider();
		setEnv("AWS_ENDPOINT_URL_SESV2", fake.url);
		fake.respondWith({
			status: 400,
			headers: { "x-amzn-errortype": "MessageRejected" },
			body: { message: "Email address is not verified" },
		});

		const error = await rejection(sesAdapter());

		expect(error).toMatchObject({
			provider: "aws-ses",
			message: "Email address is not verified",
		});
	});
});

interface SmtpSession {
	envelopeFrom: string;
	recipients: string[];
	data: string;
	authenticated: boolean;
}

interface FakeSmtp {
	port: number;
	sessions: SmtpSession[];
	rejectRecipients: boolean;
	recipientReply: string;
}

const startSmtp = async (): Promise<FakeSmtp> => {
	const sessions: SmtpSession[] = [];
	const state: FakeSmtp = {
		port: 0,
		sessions,
		rejectRecipients: false,
		recipientReply: "550 5.1.1 mailbox unavailable",
	};
	const sockets = new Set<Socket>();
	const server: TcpServer = createTcpServer((socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		const session: SmtpSession = {
			envelopeFrom: "",
			recipients: [],
			data: "",
			authenticated: false,
		};
		let inData = false;
		let buffer = "";
		socket.write("220 fake.smtp ESMTP\r\n");
		socket.on("error", () => undefined);
		socket.on("data", (chunk) => {
			buffer += chunk.toString("utf8");
			while (buffer.length > 0) {
				if (inData) {
					const end = buffer.indexOf("\r\n.\r\n");
					if (end === -1) return;
					session.data = buffer.slice(0, end);
					buffer = buffer.slice(end + 5);
					inData = false;
					sessions.push(session);
					socket.write("250 2.0.0 queued as fake-queue-id\r\n");
					continue;
				}
				const lineEnd = buffer.indexOf("\r\n");
				if (lineEnd === -1) return;
				const line = buffer.slice(0, lineEnd);
				buffer = buffer.slice(lineEnd + 2);
				const upper = line.toUpperCase();
				if (upper.startsWith("EHLO")) {
					socket.write(
						"250-fake.smtp\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n",
					);
				} else if (upper.startsWith("AUTH PLAIN")) {
					session.authenticated = true;
					socket.write("235 2.7.0 authenticated\r\n");
				} else if (upper.startsWith("MAIL FROM:")) {
					session.envelopeFrom = line.slice("MAIL FROM:".length).trim();
					socket.write("250 2.1.0 ok\r\n");
				} else if (upper.startsWith("RCPT TO:")) {
					if (state.rejectRecipients) {
						socket.write(`${state.recipientReply}\r\n`);
					} else {
						session.recipients.push(line.slice("RCPT TO:".length).trim());
						socket.write("250 2.1.5 ok\r\n");
					}
				} else if (upper === "DATA") {
					inData = true;
					socket.write("354 go ahead\r\n");
				} else if (upper === "QUIT") {
					socket.end("221 bye\r\n");
				} else if (upper === "RSET") {
					socket.write("250 ok\r\n");
				} else {
					socket.write("502 unsupported\r\n");
				}
			}
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	// SAFETY: listen(0, host) binds a TCP address, never a pipe path.
	state.port = (server.address() as AddressInfo).port;
	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				for (const socket of sockets) socket.destroy();
			}),
	);
	return state;
};

const header = (data: string, name: string): string | undefined =>
	new RegExp(`^${name}: (.*)$`, "im").exec(data)?.[1]?.trim();

describe("Nodemailer adapter against a fake SMTP server", () => {
	const smtpAdapter = (port: number) =>
		nodemailerAdapter({
			...baseOptions,
			host: "127.0.0.1",
			port,
			auth: { user: "smtp-user", pass: "smtp-pass" },
		});

	it("sends the full message and returns the SMTP message id", async () => {
		const smtp = await startSmtp();

		const result = await smtpAdapter(smtp.port).send(message);

		expect(smtp.sessions).toHaveLength(1);
		const [session] = smtp.sessions;
		expect(session?.authenticated).toBe(true);
		expect(session?.envelopeFrom).toContain("billing@example.test");
		const envelope = session?.recipients.map((entry) =>
			entry.replace(/[<>]/g, ""),
		);
		expect(envelope?.sort()).toEqual(
			[...message.to, ...message.cc, ...message.bcc].sort(),
		);
		const data = session?.data ?? "";
		expect(header(data, "To")).toBe("ada@example.test, grace@example.test");
		expect(header(data, "Cc")).toBe("cc-one@example.test, cc-two@example.test");
		expect(header(data, "Reply-To")).toBe("reply@example.test");
		expect(header(data, "Subject")).toBe("Invoice INV-0042");
		expect(header(data, "From")).toContain("billing@example.test");
		expect(data).not.toMatch(/^Bcc:/im);
		expect(data).toContain(message.html);
		expect(data).toContain(message.text);
		const sentId = header(data, "Message-ID");
		expect(sentId).toBeDefined();
		expect(result.provider).toBe("nodemailer");
		expect(result.id).toBe(sentId);
		expect([...result.accepted].sort()).toEqual(
			[...message.to, ...message.cc, ...message.bcc].sort(),
		);
	});

	it("turns an SMTP refusal into a delivery error named nodemailer", async () => {
		const smtp = await startSmtp();
		smtp.rejectRecipients = true;

		const error = await rejection(smtpAdapter(smtp.port));

		expect(error).toMatchObject({ provider: "nodemailer" });
		expect(error.message).toContain("mailbox unavailable");
	});
});

describe("retry flag of every adapter", () => {
	const failureStatuses = [
		{ label: "a client error", status: 422, retryable: false },
		{ label: "a rate limit", status: 429, retryable: true },
		{ label: "a server error", status: 503, retryable: true },
	] as const;

	describe.each(failureStatuses)(
		"on $label ($status)",
		({ status, retryable }) => {
			it("flags Postmark", async () => {
				const fake = await provider();
				redirectFetchTo(fake);
				fake.respondWith({
					status,
					body: { ErrorCode: 300, Message: "Postmark refused" },
				});

				const error = await rejection(
					postmarkAdapter({ ...baseOptions, serverToken: "pm-token" }),
				);

				expect(error).toMatchObject({ provider: "postmark", retryable });
			});

			it("flags MailerSend", async () => {
				const fake = await provider();
				redirectFetchTo(fake);
				fake.respondWith({ status, body: { message: "MailerSend refused" } });

				const error = await rejection(
					mailerSendAdapter({ ...baseOptions, apiKey: "ms-key" }),
				);

				expect(error).toMatchObject({ provider: "mailersend", retryable });
			});

			it("flags Inbound", async () => {
				const fake = await provider();
				fake.respondWith({ status, body: { error: "Inbound refused" } });

				const error = await rejection(
					inboundAdapter({
						...baseOptions,
						apiKey: "in-key",
						clientOptions: { baseURL: fake.url, maxRetries: 0 },
					}),
				);

				expect(error).toMatchObject({ provider: "inbound", retryable });
			});

			it("flags AWS SES", async () => {
				const fake = await provider();
				setEnv("AWS_ENDPOINT_URL_SESV2", fake.url);
				setEnv("AWS_MAX_ATTEMPTS", "1");
				fake.respondWith({
					status,
					headers: { "x-amzn-errortype": "SesRefused" },
					body: { message: "SES refused" },
				});

				const error = await rejection(
					awsSesAdapter({
						...baseOptions,
						region: "us-east-1",
						credentials: { accessKeyId: "AKIATEST", secretAccessKey: "secret" },
					}),
				);

				expect(error).toMatchObject({ provider: "aws-ses", retryable });
			});

			it("flags SendGrid", async () => {
				const client: SendGridClient = {
					setApiKey: () => undefined,
					send: () =>
						Promise.reject(
							Object.assign(new Error("SendGrid refused"), {
								code: status,
							}),
						),
				};

				const error = await rejection(
					sendgridAdapter({ ...baseOptions, apiKey: "SG.key", client }),
				);

				expect(error).toMatchObject({ provider: "sendgrid", retryable });
			});

			it("flags Resend", async () => {
				const client = {
					emails: {
						send: () =>
							Promise.resolve({
								data: null,
								error: {
									name: "validation_error" as const,
									message: "Resend refused",
									statusCode: status,
								},
								headers: null,
							}),
					},
				};

				const error = await rejection(
					resendAdapter({ ...baseOptions, apiKey: "re_key", client }),
				);

				expect(error).toMatchObject({ provider: "resend", retryable });
			});
		},
	);

	describe("Nodemailer", () => {
		const smtpAdapter = (port: number) =>
			nodemailerAdapter({
				...baseOptions,
				host: "127.0.0.1",
				port,
				auth: { user: "smtp-user", pass: "smtp-pass" },
			});

		it("flags a 550 mailbox refusal as permanent", async () => {
			const smtp = await startSmtp();
			smtp.rejectRecipients = true;
			smtp.recipientReply = "550 5.1.1 mailbox unavailable";

			const error = await rejection(smtpAdapter(smtp.port));

			expect(error.retryable).toBe(false);
		});

		it("flags a 450 temporary refusal as retryable", async () => {
			const smtp = await startSmtp();
			smtp.rejectRecipients = true;
			smtp.recipientReply = "450 4.2.1 mailbox busy";

			const error = await rejection(smtpAdapter(smtp.port));

			expect(error.retryable).toBe(true);
		});

		it("flags a refused connection as retryable", async () => {
			const smtp = await startSmtp();
			const refusedPort = smtp.port;
			await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));

			const error = await rejection(smtpAdapter(refusedPort));

			expect(error.retryable).toBe(true);
		});
	});
});
