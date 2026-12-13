<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Errors</h1>

<p align="center">
  Private package defining typed API errors and provider error codes.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/errors"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/errors"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

**Private workspace** · `@senly/errors` · [Source files](https://github.com/selemondev/senly/tree/dev/packages/errors/src)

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

The error carries a machine-readable code and HTTP status for route handlers. Keep published error codes stable without renaming them.

Omit API keys, tokens, passwords, and credentials from error context, and attach only non-sensitive diagnostic IDs.

## Source files

- [`index.ts`](./src/index.ts)
- [`base-error-codes.ts`](./src/base-error-codes.ts)
- [`utils.ts`](./src/utils.ts)

## Documentation

- [Error catalog](https://beta.senly.dev/docs/errors)
- [Logging and errors](https://beta.senly.dev/docs/logging-and-errors)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/errors/LICENSE)
