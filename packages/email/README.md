<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Email</h1>

<p align="center">
  Provider-agnostic transactional email infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/email">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/email">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Email provides a unified abstraction for transactional
email delivery across multiple email providers.

It separates email delivery from billing logic, allowing
applications to choose their own email infrastructure,
credentials, and branding.

From invoices and payment confirmations to subscription
notifications and payment reminders, Senly Email provides
the delivery layer for billing-related communications.

## Features

- **Provider-agnostic** — Integrate email delivery through
  a consistent adapter interface.
- **Bring your own credentials** — Use your existing email
  infrastructure and provider accounts.
- **[SMTP support](https://senly.dev/docs/email/nodemailer)** —
  Connect to SMTP servers through Nodemailer.
- **Multiple providers** — Integrations with Amazon SES,
  MailerSend, Postmark, Resend, and SendGrid.
- **Custom branding** — Configure sender identities,
  company logos, and reply addresses.
- **Custom email writers** — Control the content and
  presentation of billing-related communications.
- **Local testing** — Capture outgoing messages in memory
  without sending real emails.

## Providers

| Provider                                              | Description                                |
| ----------------------------------------------------- | ------------------------------------------ |
| [Amazon SES](https://senly.dev/docs/email)            | Email delivery through AWS infrastructure. |
| [MailerSend](https://senly.dev/docs/email)            | Transactional email delivery.              |
| [Postmark](https://senly.dev/docs/email)              | Transactional email infrastructure.        |
| [Resend](https://senly.dev/docs/email)                | Developer-focused email delivery.          |
| [SendGrid](https://senly.dev/docs/email)              | Email delivery through SendGrid.           |
| [Nodemailer](https://senly.dev/docs/email/nodemailer) | SMTP-based email delivery.                 |

## Architecture

Senly Email separates the generation of billing communications
from their delivery.

```mermaid
graph TD
    A[Senly Core] --> B[Billing Events]
    B --> C[Email Writers]
    C --> D[Senly Email]

    D --> E[Amazon SES]
    D --> F[MailerSend]
    D --> G[Postmark]
    D --> H[Resend]
    D --> I[SendGrid]
    D --> J[Nodemailer]
    D --> K[In-memory Testing]
```

Applications retain control over their email content,
branding, provider configuration, and delivery infrastructure.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

Install Senly Email alongside your chosen email provider.
The following example uses Nodemailer for SMTP delivery.

Nodemailer requires version `^9.0.6` or `^10.0.0`.

```sh
npm install @senlys/email nodemailer
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/email nodemailer

# Yarn
yarn add @senlys/email nodemailer

# Bun
bun add @senlys/email nodemailer
```

</details>

### Basic Usage

Configure an email adapter using your own SMTP credentials.

`src/email.ts`

```ts
import { nodemailerAdapter } from "@senlys/email/nodemailer-adapter";

export const email = nodemailerAdapter({
	host: process.env.SMTP_HOST!,
	port: Number(process.env.SMTP_PORT),
	auth: {
		user: process.env.SMTP_USER!,
		pass: process.env.SMTP_PASS!,
	},
	from: process.env.EMAIL_FROM!,
});
```

Keep provider credentials on the server.

See the [SMTP documentation](https://senly.dev/docs/email/nodemailer)
for configuration and integration instructions.

## Testing

Senly Email supports in-memory email capture, allowing
developers to test billing communications without connecting
to an external email provider.

Inspect recipients, subjects, and message content as part
of local development and automated tests.

## Related Packages

| Package                 | Description                                         |
| ----------------------- | --------------------------------------------------- |
| [Core](../senly)        | Billing engine and transactional email integration. |
| [Webhooks](../webhooks) | Event-driven communication infrastructure.          |
| [Sandbox](../sandbox)   | Local financial network simulation.                 |
| [CLI](../cli)           | Development tooling and billing workflow testing.   |

## Documentation

Visit the [email documentation](https://senly.dev/docs/email)
for provider configuration, adapter integration, branding,
custom email writers, and testing.

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
