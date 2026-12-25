<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Errors</h1>

<p align="center">
  Give each API error a code and an HTTP status.
</p>

<p align="center">
  <a href="https://senly.dev/docs/errors">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/errors">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Errors helps developers distinguish common failures, such as a missing customer or a failed payment, without matching the text of an error message.

## Features

- **[Typed API errors](https://senly.dev/docs/errors)** · Pair an error message with a code and an HTTP status.
- **[Error messages](https://senly.dev/docs/logging-and-errors)** · Look up the default message for a Senly error code.
- **[Context](https://senly.dev/docs/logging-and-errors)** · Include a customer ID to identify the affected record.

## Getting Started

This package is private to the Senly workspace. It has no separate install.

Construct an `ApiError` with a message, a stable error code, an HTTP status, and non-sensitive diagnostic context.

`customer-not-found.ts`

```ts
import { ApiError } from "@senly/errors";

export function customerNotFound(customerId: string) {
	return new ApiError("Customer not found", "CUSTOMER_NOT_FOUND", 404, {
		customerId,
	});
}
```

`customerNotFound` returns an `ApiError` with the message `Customer not found`, code `CUSTOMER_NOT_FOUND`, HTTP status `404`, and the `customerId` value. Omit API keys, tokens, passwords, and credentials from error context.

See the [error catalog](https://senly.dev/docs/errors) for payment and refund errors.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
