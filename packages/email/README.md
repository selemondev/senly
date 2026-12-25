<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Email</h1>

<p align="center">
  Send transactional billing emails through SMTP or provider SDK adapters.
</p>

<p align="center">
  <a href="https://senly.dev/docs/email">Documentation</a> · <a href="https://senly.dev/docs/email/nodemailer">SMTP guide</a> · <a href="https://github.com/selemondev/senly/tree/dev/packages/email">Source</a> · <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Requirements

| Requirement             | Supported version     |
| ----------------------- | --------------------- |
| Node.js                 | `24` or later, or Bun |
| `nodemailer` (for SMTP) | `^9.0.6` or `^10.0.0` |

## Install

| Package manager | Command                                     |
| --------------- | ------------------------------------------- |
| npm             | `npm install @senlys/email@next nodemailer` |
| pnpm            | `pnpm add @senlys/email@next nodemailer`    |
| Yarn            | `yarn add @senlys/email@next nodemailer`    |
| Bun             | `bun add @senlys/email@next nodemailer`     |

## Quick start

Add SMTP credentials and the sender address to `.env`. For local testing, copy credentials from the [Mailtrap Email Sandbox](https://senly.dev/docs/email/nodemailer#1-set-up-mailtrap-sandbox).

`.env`

```bash
SMTP_HOST=sandbox.smtp.mailtrap.io
SMTP_PORT=2525
SMTP_USER=mailtrap-sandbox-username
SMTP_PASS=mailtrap-sandbox-password
EMAIL_FROM="Acme Billing <billing@acme.example>"
```

Create a reusable SMTP adapter in `src/email.ts`.

`src/email.ts`

```ts
import { nodemailerAdapter } from "@senlys/email/nodemailer-adapter";

export const email = nodemailerAdapter({
	host: process.env.SMTP_HOST!,
	port: Number(process.env.SMTP_PORT!),
	auth: {
		user: process.env.SMTP_USER!,
		pass: process.env.SMTP_PASS!,
	},
	from: process.env.EMAIL_FROM!,
	brand: {
		name: "Acme Ltd",
		logoUrl: "https://acme.example/logo.png",
		supportEmail: "support@acme.example",
	},
});
```

`email` exports an SMTP adapter with the Acme Ltd header and `support@acme.example` as the default reply-to address. Pass `email` to the `email` option in `createSenly` with `version` set to `"2026-11-26"`. See [Billing configuration](https://senly.dev/docs/configuration) for Core setup. If a required field is empty or `brand.logoUrl` is not an absolute `https` URL, startup throws `SenlyError`. For production credentials, follow the [Nodemailer SMTP guide](https://senly.dev/docs/email/nodemailer) and [production SMTP providers](https://senly.dev/docs/email/nodemailer#production-smtp-providers).

## Delivery adapters

| Provider                                              | Import                             | Peer SDK                | Supported version     |
| ----------------------------------------------------- | ---------------------------------- | ----------------------- | --------------------- |
| [Amazon SES](https://senly.dev/docs/email/aws-ses)    | `@senlys/email/aws-ses-adapter`    | `@aws-sdk/client-sesv2` | `^3.1147.0`           |
| [MailerSend](https://senly.dev/docs/email/mailersend) | `@senlys/email/mailersend-adapter` | `mailersend`            | `^3.7.0`              |
| [Nodemailer](https://senly.dev/docs/email/nodemailer) | `@senlys/email/nodemailer-adapter` | `nodemailer`            | `^9.0.6` or `^10.0.0` |
| [Postmark](https://senly.dev/docs/email/postmark)     | `@senlys/email/postmark-adapter`   | `postmark`              | `^5.1.0`              |
| [Resend](https://senly.dev/docs/email/resend)         | `@senlys/email/resend-adapter`     | `resend`                | `^6.32.1`             |
| [SendGrid](https://senly.dev/docs/email/sendgrid)     | `@senlys/email/sendgrid-adapter`   | `@sendgrid/mail`        | `^8.1.6`              |

Every built-in adapter accepts `from`, optional `replyTo`, and optional `brand`. Keep SMTP passwords, API keys, and tokens in server environment variables. Custom HTML and plain text templates connect through `emailWriters` in Core with engines such as [Mailemon](https://mailemon.senly.dev/).

## Capture messages in tests

Define an in-memory adapter with `defineEmailAdapter` to record outgoing messages during local tests.

`src/memory-email.ts`

```ts
import {
	defineEmailAdapter,
	EmailDeliveryError,
	type SendParams,
	type SendResult,
} from "@senlys/email";

const inbox: SendParams[] = [];

export const memoryEmailAdapter = defineEmailAdapter({
	provider: "memory",
	async send(message: Readonly<SendParams>): Promise<SendResult> {
		const accepted =
			typeof message.to === "string" ? [message.to] : [...message.to];
		if (accepted.length === 0) {
			throw new EmailDeliveryError("Recipient is required.", {
				provider: "memory",
				retryable: false,
			});
		}
		inbox.push({ ...message });
		return { provider: "memory", accepted };
	},
});

const result = await memoryEmailAdapter.send({
	to: "clara.bennett@acme.example",
	subject: "Invoice INV-0001 paid",
	html: "<p>Payment of USD 49.00 received for invoice INV-0001.</p>",
	text: "Payment of USD 49.00 received for invoice INV-0001.",
});

console.log(result.provider, inbox[0]?.subject);
```

Executing `src/memory-email.ts` prints `memory Invoice INV-0001 paid` and sends no external mail. For permanent provider failures, throw `EmailDeliveryError` with `retryable` set to `false`.

## Documentation

- [Email overview](https://senly.dev/docs/email)
- [Nodemailer SMTP guide](https://senly.dev/docs/email/nodemailer)
- [Billing configuration](https://senly.dev/docs/configuration)
- [Mailemon email templates](https://mailemon.senly.dev/)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/email/LICENSE). © 2026 Senly.
