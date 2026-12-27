<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Errors</h1>

<p align="center">
  Structured error contracts for billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/errors">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/errors">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Errors provides the shared error contracts, error codes,
and contextual information used throughout the Senly ecosystem.

It establishes a consistent approach to representing failures
across billing operations, payment integrations, and application
boundaries, allowing developers to identify, interpret, and handle
errors programmatically.

Applications and packages can rely on structured error codes
rather than parsing human-readable error messages.

## Features

- **Structured errors** — Represent failures with explicit error
  codes, messages, HTTP status codes, and contextual information.
- **Shared error contracts** — Maintain consistent error
  semantics across the Senly ecosystem.
- **Domain-specific errors** — Distinguish failures across
  billing, payments, refunds, and customer operations.
- **Programmatic error handling** — Identify failures through
  error codes independently of their human-readable messages.
- **Error messages** — Access consistent default messages
  associated with error codes.
- **Contextual information** — Associate failures with relevant
  application and billing resources.
- **API integration** — Represent application failures alongside
  their corresponding HTTP status codes.

## Getting Started

### Installation

Senly Errors is an internal package within the Senly workspace
and is not published independently.

For workspace development, follow the
[project setup instructions](../../CONTRIBUTING.md#set-up-the-project).

### Basic Usage

Create a structured error with an explicit error code,
HTTP status, and contextual information.

`customer.ts`

```ts
import { ApiError } from "@senly/errors";

export function customerNotFound(customerId: string) {
	return new ApiError("Customer not found", "CUSTOMER_NOT_FOUND", 404, {
		customerId,
	});
}
```

This associates the failure with a specific customer while
providing a consistent error code that consumers can handle
programmatically.

Avoid including credentials, secrets, or sensitive customer
information in error messages and contextual metadata.

## Related Packages

| Package             | Description                                            |
| ------------------- | ------------------------------------------------------ |
| [Core](../senly)    | Billing engine, API endpoints, and payment operations. |
| [Shared](../shared) | Common contracts, types, and utilities.                |
| [Logger](../logger) | Structured logging and application diagnostics.        |

## Documentation

- [Error Reference](https://senly.dev/docs/errors)
- [Logging and Error Handling](https://senly.dev/docs/logging-and-errors)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
