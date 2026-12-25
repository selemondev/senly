<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Email</h1>

<p align="center">
  Send invoices and payment reminders through your email provider.
</p>

<p align="center">
  <a href="https://senly.dev/docs/email">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/email">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Email sends billing messages through SMTP or a supported email service. You can also capture messages in tests without sending them to customers.

## Features

- **[SMTP delivery](https://senly.dev/docs/email/nodemailer)** · Send billing emails through an SMTP server with Nodemailer.
- **[Provider adapters](https://senly.dev/docs/email)** · Connect Amazon SES, MailerSend, Postmark, Resend, or SendGrid.
- **[Custom branding](https://senly.dev/docs/configuration)** · Set a sender address, reply-to address, HTTPS logo URL, and custom templates.
- **[Test capture](https://senly.dev/docs/email)** · Record outgoing messages in memory during local tests without sending external mail.

## Getting Started

Use Node.js 24 or later, or Bun, with Nodemailer `^9.0.6` or `^10.0.0` for SMTP. Keep SMTP passwords, API keys, and tokens in server environment variables.

```sh
npm install @senlys/email@next nodemailer
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/email@next nodemailer`
- Yarn · `yarn add @senlys/email@next nodemailer`
- Bun · `bun add @senlys/email@next nodemailer`

</details>

Add your SMTP credentials to `.env`, create an adapter, and pass it to Core. Read the [Nodemailer SMTP guide](https://senly.dev/docs/email/nodemailer) to test locally or connect a production provider.

<details>
<summary>SMTP with Nodemailer</summary>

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

</details>

<details>
<summary>Capture messages in tests</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
