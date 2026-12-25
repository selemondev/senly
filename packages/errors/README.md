<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Errors</h1>

<p align="center">
  Create typed API errors and provider error codes across Senly packages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/errors"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/errors">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The Errors package is private to the Senly workspace and has no standalone install.

## Create a typed API error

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

## Source files

- [`index.ts`](./src/index.ts)
- [`base-error-codes.ts`](./src/base-error-codes.ts)
- [`utils.ts`](./src/utils.ts)

## Documentation

- [Error catalog](https://senly.dev/docs/errors)
- [Logging and errors](https://senly.dev/docs/logging-and-errors)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/errors/LICENSE). © 2026 Senly.
