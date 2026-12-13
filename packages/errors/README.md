<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Errors</h1>

<p align="center">
  Private workspace package defining typed API errors and provider error codes.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/errors"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/errors">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

This private workspace package is bundled into public Senly packages and is not published to npm.

## Create a typed API error

Construct an `ApiError` for a missing customer with a stable error code and HTTP status.

```ts
import { ApiError } from "@senly/errors";

export function customerNotFound(customerId: string) {
	return new ApiError("Customer not found", "CUSTOMER_NOT_FOUND", 404, {
		customerId,
	});
}
```

The error carries a machine-readable code and HTTP status for route handlers. Keep published error codes stable without renaming them. Omit API keys, tokens, passwords, and credentials from error context, and attach only non-sensitive diagnostic IDs.

## Source files

- [`index.ts`](./src/index.ts)
- [`base-error-codes.ts`](./src/base-error-codes.ts)
- [`utils.ts`](./src/utils.ts)

## Documentation

- [Error catalog](https://beta.senly.dev/docs/errors)
- [Logging and errors](https://beta.senly.dev/docs/logging-and-errors)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/errors/LICENSE). © 2026 Senly.
