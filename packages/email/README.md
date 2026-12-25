<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Email</h1>

<p align="center">
  Billing emails for invoices and payment reminders.
</p>

<p align="center">
  <a href="https://senly.dev/docs/email">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/email">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Email sends invoices and payment reminders through an email provider.

## Features

- **[SMTP](https://senly.dev/docs/email/nodemailer)** · Send mail through an existing SMTP server with Nodemailer.
- **[Email services](https://senly.dev/docs/email)** · Choose Amazon SES, MailerSend, Postmark, Resend, or SendGrid.
- **[Branding](https://senly.dev/docs/configuration)** · Add a company logo, sender name, and reply address to billing emails.
- **[Tests](https://senly.dev/docs/email)** · Capture outgoing mail in memory to review recipients and message content.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. The SMTP setup needs Nodemailer `^9.0.6` or `^10.0.0`.

```sh
npm install @senlys/email@next nodemailer
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add @senlys/email@next nodemailer`
- Yarn · `yarn add @senlys/email@next nodemailer`
- Bun · `bun add @senlys/email@next nodemailer`

</details>

### Basic Usage

Set the SMTP credentials and sender address on the server. See the [SMTP guide](https://senly.dev/docs/email/nodemailer).

`src/email.ts`

```ts
import { nodemailerAdapter } from "@senlys/email/nodemailer-adapter";

export const email = nodemailerAdapter({
	host: process.env.SMTP_HOST!,
	port: Number(process.env.SMTP_PORT),
	auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASS! },
	from: process.env.EMAIL_FROM!,
});
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
