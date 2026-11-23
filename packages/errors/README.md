# @senly/errors

Typed errors, stable error codes, and provider error normalization for Senly packages and services.

## What it provides

- Error classes for API, validation, delivery, schema, and persistence operations.
- Stable error codes with default messages.
- Senly's payment error definitions, worded for the payment network a payment used.
- Provider error maps that turn a provider's result codes into Senly payment error codes.
- Shared TypeScript contracts for stored payment errors and agent guidance.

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

## Build a payment error

```ts
import { MPESA_ERROR_SOURCE, paymentErrorFor } from "@senly/errors";

const lastError = paymentErrorFor(
	"insufficient_funds",
	new Date(),
	MPESA_ERROR_SOURCE,
);

console.log(lastError.code);
console.log(lastError.message);
```

`paymentErrorFor` takes a Senly payment error code, the time of the failure and a `PaymentErrorSource`. The source carries the network's display name, which fills the `{network}` placeholder in each message, and the provider's `ProviderErrors`, which add the provider's own codes and wording. `paymentErrorFor` returns the structure stored on a payment intent's `last_error`: `type`, `code`, `message`, `action`, `agent`, `url`, `provider_code` and `timestamp`. A code the source does not know takes the `unknown_error` definition.

## Map a provider result code

```ts
import { MPESA_ERROR_SOURCE, providerPaymentError } from "@senly/errors";

const { error, unmapped } = providerPaymentError(
	"collect",
	"1",
	new Date(),
	MPESA_ERROR_SOURCE,
);

console.log(error.code);
console.log(error.provider_code);
console.log(unmapped);
```

`providerPaymentError` looks up a raw result code in the map for one operation: `collect`, `refund`, `payout` or `balance`. A code the map does not list takes the provider's fallback code, and `unmapped` is `true`. `provider_code` keeps the raw provider code.

## Word an error for the buyer

```ts
import { customerPaymentMessage, MPESA_ERROR_SOURCE } from "@senly/errors";

console.log(customerPaymentMessage("insufficient_funds", MPESA_ERROR_SOURCE));
```

`customerPaymentMessage` returns the sentence shown to the buyer, and a generic sentence for a `null` or unmapped code. `guidanceForErrorCode` returns the `action` and `agent` block for a payment error code or an API error code.

## Payment error exports

| Export                                                                                                                              | Purpose                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `PAYMENT_ERROR_DEFINITIONS`                                                                                                         | Every core payment error definition, keyed by code.                    |
| `SERVED_PAYMENT_ERROR_CODES`                                                                                                        | Every payment error code Senly can store on a record.                  |
| `paymentErrorFor`                                                                                                                   | Builds a stored payment error from a Senly code and a source.          |
| `providerPaymentError`                                                                                                              | Builds a stored payment error from a raw provider result code.         |
| `paymentErrorDefinitionFor`                                                                                                         | Returns the worded definition for a code and a source.                 |
| `renderPaymentErrorDefinition`                                                                                                      | Fills one core definition with a network name and provider wording.    |
| `customerPaymentMessage`                                                                                                            | Returns the buyer sentence for a code.                                 |
| `guidanceForErrorCode`                                                                                                              | Returns the action and agent guidance for a code.                      |
| `MPESA_PROVIDER_ERRORS`                                                                                                             | M-PESA's result code maps, fallback code, own definitions and wording. |
| `MPESA_ERROR_SOURCE`                                                                                                                | The M-PESA network name with `MPESA_PROVIDER_ERRORS`.                  |
| `MPESA_ERROR_DEFINITIONS`                                                                                                           | Error definitions only M-PESA serves.                                  |
| `DARAJA_COLLECT_ERROR_CODES`                                                                                                        | Daraja collection result codes mapped to Senly codes.                  |
| `DARAJA_REVERSAL_ERROR_CODES`                                                                                                       | Daraja reversal result codes mapped to Senly codes.                    |
| `DARAJA_B2C_ERROR_CODES`                                                                                                            | Daraja payout result codes mapped to Senly codes.                      |
| `DARAJA_ACCOUNT_BALANCE_ERROR_CODES`                                                                                                | Daraja account balance result codes mapped to Senly codes.             |
| `PaymentErrorSource`, `ProviderErrors`, `PaymentErrorDefinition`, `PaymentErrorWording`, `ProviderErrorContext`, `PaymentErrorCode` | The types behind the functions above.                                  |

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
| `@senly/errors`                  | Error classes and payment error wording.               |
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

## Removed and renamed exports

These exports are gone. Use the replacement in the right column.

| Removed export                                | Replacement                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| `ERROR_REGISTRY`                              | `MPESA_PROVIDER_ERRORS`, or the `ProviderErrors` of the payment's provider.    |
| `createProviderError`                         | `providerPaymentError` with the operation and a `PaymentErrorSource`.          |
| `createPaymentError`                          | `paymentErrorFor`, or `providerPaymentError` with the `collect` operation.     |
| `createRefundError`                           | `providerPaymentError` with the `refund` operation.                            |
| `createPayoutError`                           | `providerPaymentError` with the `payout` operation.                            |
| `createAccountBalanceError`                   | `providerPaymentError` with the `balance` operation.                           |
| `TEST_CLOCK_OUTCOMES`, `TestClockOutcomeName` | Moved into Senly core, which owns test clocks. They are no longer public.      |
| `DARAJA_ERROR_CODES`                          | `DARAJA_COLLECT_ERROR_CODES`.                                                  |
| `CanonicalDarajaErrorCode`                    | `MpesaErrorCode` for M-PESA's own codes, or `PaymentErrorCode` for core codes. |
| `ProviderId`                                  | None. A provider is named by its adapter id string.                            |
| `ProviderAdapter`                             | `ProviderErrors`.                                                              |
| `ErrorDefinition`, `ErrorDefinitionResponse`  | `PaymentErrorDefinition`.                                                      |
| `ErrorResponse`                               | `PaymentError` from `@senly/errors/types`.                                     |
| `ErrorMap`, `IndexableRegistry`               | The `codes` maps of `ProviderErrors`.                                          |

These HTTP API error codes are renamed. API version 2026-08-27 still serves the old code.

| Old code                            | New code                               |
| ----------------------------------- | -------------------------------------- |
| `STK_PUSH_FAILED`                   | `PAYMENT_PROMPT_FAILED`                |
| `REFUND_MPESA_BALANCE_INSUFFICIENT` | `REFUND_PROVIDER_BALANCE_INSUFFICIENT` |
