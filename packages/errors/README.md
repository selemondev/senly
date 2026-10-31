# @senly/errors

Typed errors, stable error codes, and provider error normalization for Senly packages and services.

## What it provides

- Error classes for API, validation, delivery, schema, and persistence operations.
- Stable error codes with default messages.
- Provider error normalization through canonical registries.
- Shared TypeScript contracts for error responses and adapters.

## Install

```sh
bun add @senly/errors
```

The package uses ECMAScript modules and does not import Node.js built-ins.

## Use an API error

```ts
import { ApiError } from "@senly/errors";

throw new ApiError("Customer not found", "CUSTOMER_NOT_FOUND", 404, {
	customerId: "cus_123",
});
```

`ApiError` stores the error code, status code, optional context, request ID, and timestamp.

## Normalize a provider error

```ts
import { createProviderError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";

const response = createProviderError(PaymentProviders.DARAJA, "1");

console.log(response.error.code);
console.log(response.error.statusCode);
```

Unknown provider result codes map to the canonical `unknown_error` definition.

## Build a payment error

```ts
import { createPaymentError, customerPaymentMessage } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";

const lastError = createPaymentError(
	PaymentProviders.DARAJA,
	"1037",
	new Date(),
);

console.log(lastError.code);
console.log(lastError.action);
console.log(customerPaymentMessage(lastError.code));
```

`createPaymentError` returns the structure stored on a payment intent's `last_error`: `type`, `code`, `message`, `action`, `url`, `provider_code` and `timestamp`. `provider_code` keeps the raw Daraja code. `customerPaymentMessage` returns the sentence shown to the buyer, and a generic sentence for any unmapped code.

## Use the base error codes

```ts
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";

const error = SENLY_BASE_ERROR_CODES.CUSTOMER_NOT_FOUND;

console.log(error.code);
console.log(error.message);
```

## Package exports

| Export                           | Purpose                                                |
| -------------------------------- | ------------------------------------------------------ |
| `@senly/errors`                  | Error classes and provider error normalization.        |
| `@senly/errors/types`            | Public error contracts and code types.                 |
| `@senly/errors/shared`           | Error definitions that providers share.                |
| `@senly/errors/utils`            | Error initialization and code normalization utilities. |
| `@senly/errors/base-error-codes` | Stable application error codes and messages.           |

## Development

```sh
bun run check
bun run build
bun run pack:dry-run
```

`check` runs the linter and TypeScript compiler. `build` creates JavaScript and declaration files in `dist`.

## Current provider support

The provider registry currently normalizes Daraja error codes.
