<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Errors</h1>

<p align="center">
  Error codes and messages for Senly.
</p>

<p align="center">
  <a href="https://senly.dev/docs/errors">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/errors">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Errors defines error codes and messages for billing, payments, and refunds.

## Features

- **[Payment failures](https://senly.dev/docs/errors)** · Distinguish a failed payment from a failed refund.
- **[Messages](https://senly.dev/docs/logging-and-errors)** · Find the default message for an error code.
- **[Context](https://senly.dev/docs/logging-and-errors)** · Identify the customer affected by a failed request.

## Getting Started

### Installation

This package is private to the Senly workspace. Follow the [project setup instructions](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md#set-up-the-project) to install the dependencies.

### Basic Usage

`customer.ts`

```ts
import { ApiError } from "@senly/errors";

export function customerNotFound(customerId: string) {
	return new ApiError("Customer not found", "CUSTOMER_NOT_FOUND", 404, {
		customerId,
	});
}
```

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
