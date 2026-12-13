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
  <a href="https://github.com/selemondev/senly/tree/dev/packages/email"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/email` · Node.js 24+

## Quick start

| Package manager | Install                          |
| --------------- | -------------------------------- |
| `npm`           | `npm install @senlys/email@next` |
| `pnpm`          | `pnpm add @senlys/email@next`    |
| `Yarn`          | `yarn add @senlys/email@next`    |
| `Bun`           | `bun add @senlys/email@next`     |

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

The adapter stores a copy of each message in a test array without sending mail. Inspect the captured `subject` in assertions.

Choose a bundled adapter subpath, install the corresponding SDK for production and keep keys server-side.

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

[MIT](https://github.com/selemondev/senly/blob/dev/packages/email/LICENSE)
