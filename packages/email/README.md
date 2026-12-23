<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Email</h1>

<p align="center">
  Send transactional billing emails through pluggable provider adapters.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/email"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/email">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Email requires Node.js 24 or later (or Bun). Deno is not supported.

Install `@senlys/email@next` and `nodemailer` to send over SMTP:

| Package manager | Install                                     |
| --------------- | ------------------------------------------- |
| `npm`           | `npm install @senlys/email@next nodemailer` |
| `pnpm`          | `pnpm add @senlys/email@next nodemailer`    |
| `Yarn`          | `yarn add @senlys/email@next nodemailer`    |
| `Bun`           | `bun add @senlys/email@next nodemailer`     |

Create a reusable SMTP adapter from environment variables:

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
});
```

Pass `email` into `createSenly()`:

```ts
import { createSenly } from "@senlys/core";

import { email } from "./email.ts";

export const billing = createSenly({
	version: "2026-11-26",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	email,
});
```

Follow the [Nodemailer SMTP guide](https://beta.senly.dev/docs/email/nodemailer) for `.env` setup, the [Mailtrap Sandbox section](https://beta.senly.dev/docs/email/nodemailer#1-set-up-mailtrap-sandbox) to verify delivery locally, and the production provider table to switch credentials via environment variables.

## Capture messages in tests

Define a local adapter with `defineEmailAdapter` to record outgoing messages in memory.

```ts
import { defineEmailAdapter, type SendParams } from "@senlys/email";

const inbox: SendParams[] = [];
const adapter = defineEmailAdapter({
	async send(message: SendParams) {
		inbox.push({ ...message });
		return { provider: "memory", accepted: [message.to].flat() };
	},
});

await adapter.send({
	to: "customer@example.com",
	subject: "Invoice paid",
	html: "<p>Payment received.</p>",
	text: "Payment received.",
});

console.log(inbox[0]?.subject);
```

The adapter stores messages in a test array and sends no mail. For sandbox or production mail, follow the [Nodemailer SMTP guide](https://beta.senly.dev/docs/email/nodemailer) or use an SDK adapter below. Keep credentials in server environment variables. Custom HTML templates work with `emailWriters` and engines such as [Mailemon](https://mailemon.senly.dev/).

## Delivery adapters

| Provider                                                   | Import                             | SDK                     |
| ---------------------------------------------------------- | ---------------------------------- | ----------------------- |
| [Amazon SES](https://beta.senly.dev/docs/email/aws-ses)    | `@senlys/email/aws-ses-adapter`    | `@aws-sdk/client-sesv2` |
| [MailerSend](https://beta.senly.dev/docs/email/mailersend) | `@senlys/email/mailersend-adapter` | `mailersend`            |
| [Nodemailer](https://beta.senly.dev/docs/email/nodemailer) | `@senlys/email/nodemailer-adapter` | `nodemailer`            |
| [Postmark](https://beta.senly.dev/docs/email/postmark)     | `@senlys/email/postmark-adapter`   | `postmark`              |
| [Resend](https://beta.senly.dev/docs/email/resend)         | `@senlys/email/resend-adapter`     | `resend`                |
| [SendGrid](https://beta.senly.dev/docs/email/sendgrid)     | `@senlys/email/sendgrid-adapter`   | `@sendgrid/mail`        |

## Documentation

- [Email overview](https://beta.senly.dev/docs/email)
- [Billing configuration](https://beta.senly.dev/docs/configuration)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/email/LICENSE). © 2026 Senly.
