# @senly/sandbox

A local, stateful payment sandbox for Senly (starting with M-PESA Daraja). It answers the same paths, JSON and error codes as Safaricom's Daraja API, keeps state in memory, and sends real STK callbacks to your app. Point any Daraja client at it by changing the base URL.

Safaricom's own sandbox does not deliver STK prompts to phones, cannot be reset, and needs a public tunnel for callbacks. This sandbox runs on your machine, settles every prompt the way you choose, and calls your local app directly.

## Start it

```sh
bunx @senly/sandbox
# or
npx @senly/sandbox
# or
pnpm dlx @senly/sandbox
```

It listens on `http://127.0.0.1:8989` and prints the values to use. Pass `--port` and `--host` to change them.

| Setting                 | Value                                                              |
| ----------------------- | ------------------------------------------------------------------ |
| Base URL                | `http://127.0.0.1:8989`                                            |
| Consumer key and secret | any non-empty pair                                                 |
| Business short code     | `174379`                                                           |
| Passkey                 | `bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919` |

### With Senly

Set `DARAJA_API_URL` and keep the sandbox credentials:

```sh
DARAJA_API_URL=http://127.0.0.1:8989
DARAJA_CONSUMER_KEY=local
DARAJA_CONSUMER_SECRET=local
DARAJA_BUSINESS_SHORT_CODE=174379
DARAJA_PASS_KEY=bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919
```

When `DARAJA_API_URL` points at a loopback host (`127.0.0.1`, `localhost` or `[::1]`) on an instance that is not in production mode:

- Senly sends Daraja callbacks to its own base URL, with no tunnel.
- Senly accepts callbacks from `127.0.0.1` and `::1`. Senly reads the caller's address only from a source you trust, so set `trustSocketAddress: true` in `createSenly`, or trust the `x-forwarded-for` header the sandbox sends.

A production instance refuses a loopback or plain `http://` `DARAJA_API_URL` at startup.

## Supported endpoints

| Method | Path                                               | Notes                                                                                                    |
| ------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| GET    | `/oauth/v1/generate?grant_type=client_credentials` | Basic auth; returns `{ access_token, expires_in: "3599" }`.                                              |
| POST   | `/mpesa/stkpush/v1/processrequest`                 | Checks the Password against the passkey, the Amount (whole shillings, at least 1) and the phone numbers. |
| POST   | `/mpesa/stkpushquery/v1/query`                     | Answers HTTP 500 `500.001.1001` with an empty message while the prompt is pending, like Safaricom.       |

Every other path answers 404 `404.001.01`. Calls without a valid token answer 404 `404.001.03` `Invalid Access Token`. A wrong Password answers 500 `500.001.1001` `Wrong credentials`. A field Daraja would refuse answers 400 `400.002.02` `Bad Request - Invalid <Field>`.

## Test phone numbers

Like test card numbers, each number below always gives the same result. Use it as `PhoneNumber` in an STK push.

| Phone number     | Scenario              | ResultCode | What happens                                                                                                                |
| ---------------- | --------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `254708000000`   | `interactive`         | set by you | Waits for a control action (approve, cancel, wrong PIN, timeout). With no action it times out with `1037` after 60 seconds. |
| `254708000001`   | `success`             | `0`        | Paid at once.                                                                                                               |
| `254708000002`   | `insufficient_funds`  | `1`        | The customer has too little money.                                                                                          |
| `254708000003`   | `no_response`         | `1037`     | The phone never answers the prompt.                                                                                         |
| `254708000004`   | `cancelled`           | `1032`     | The customer cancels the prompt.                                                                                            |
| `254708000005`   | `wrong_pin`           | `2001`     | The customer enters a wrong PIN.                                                                                            |
| `254708000006`   | `subscriber_locked`   | `1001`     | Another payment is already in progress for the customer.                                                                    |
| `254708000007`   | `transaction_expired` | `1019`     | The prompt expires before the customer acts.                                                                                |
| `254708000008`   | `push_failed`         | `1025`     | M-PESA fails to send the prompt to the phone.                                                                               |
| `254708000009`   | `slow_success`        | `0`        | Paid after 30 seconds. The status query answers `500.001.1001` until then.                                                  |
| `254708000010`   | `duplicate_callback`  | `0`        | Paid at once. The callback arrives twice.                                                                                   |
| `254708000011`   | `lost_callback`       | `0`        | Paid at once. The callback never arrives, but the status query reports the payment.                                         |
| any other number | `default`             | `0`        | Paid after a short delay (3 seconds by default).                                                                            |

The `ResultDesc` of each callback and status query is the text Daraja sends for that code. The table is exported as `TEST_PHONE_NUMBERS`, with the codes and texts in `STK_RESULTS`, so tools can show the same list. `GET /sandbox/test-phone-numbers` returns it as JSON.

To pick a scenario for one request without changing the phone number, send the scenario name in the `X-Sandbox-Scenario` header:

```sh
curl -H "X-Sandbox-Scenario: cancelled" ...
```

The sandbox picks the result in this order: a control action, the `X-Sandbox-Scenario` header, the test phone number, then the default.

## Control API

The control API has no authentication. Run the sandbox only on a trusted machine.

| Method | Path                                            | What it does                                                              |
| ------ | ----------------------------------------------- | ------------------------------------------------------------------------- |
| GET    | `/sandbox/prompts`                              | Lists pending prompts.                                                    |
| GET    | `/sandbox/prompts/:checkoutRequestId`           | Shows one prompt in any state.                                            |
| POST   | `/sandbox/prompts/:checkoutRequestId/approve`   | Pays the prompt (`0`).                                                    |
| POST   | `/sandbox/prompts/:checkoutRequestId/cancel`    | Cancels it (`1032`).                                                      |
| POST   | `/sandbox/prompts/:checkoutRequestId/wrong-pin` | Fails it with a wrong PIN (`2001`).                                       |
| POST   | `/sandbox/prompts/:checkoutRequestId/timeout`   | Times it out (`1037`).                                                    |
| GET    | `/sandbox/callbacks`                            | Lists callbacks with each delivery attempt.                               |
| GET    | `/sandbox/requests`                             | Lists the last 1000 requests, with the reason each failed request failed. |
| GET    | `/sandbox/test-phone-numbers`                   | Returns the test phone number table.                                      |
| POST   | `/sandbox/reset`                                | Forgets prompts, callbacks and the request log. Issued tokens stay valid. |

A control action settles the prompt at once and sends its callback. A prompt settles once: a second action answers 409.

A prompt moves from `pending` to one of `completed`, `cancelled`, `timed_out` or `failed`.

## Callbacks

The sandbox POSTs the STK callback as JSON to the `CallBackURL` with `x-forwarded-for: 196.201.214.200`, one of Safaricom's callback addresses. A non-2xx answer or a network error is retried after 2, 10 and 30 seconds.

## A full session

```sh
B=http://127.0.0.1:8989
TOKEN=$(curl -s -u key:secret "$B/oauth/v1/generate?grant_type=client_credentials" | jq -r .access_token)
TS=$(TZ=Africa/Nairobi date +%Y%m%d%H%M%S)
PW=$(printf '174379bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919%s' "$TS" | base64)

ID=$(curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  "$B/mpesa/stkpush/v1/processrequest" -d "{
    \"BusinessShortCode\": 174379, \"Password\": \"$PW\", \"Timestamp\": \"$TS\",
    \"TransactionType\": \"CustomerPayBillOnline\", \"Amount\": 1,
    \"PartyA\": 254708000000, \"PartyB\": 174379, \"PhoneNumber\": 254708000000,
    \"CallBackURL\": \"http://127.0.0.1:3000/payment_intents/callback\",
    \"AccountReference\": \"INV-1\", \"TransactionDesc\": \"Invoice\"}" | jq -r .CheckoutRequestID)

curl -s -X POST "$B/sandbox/prompts/$ID/approve"
```

## In-process use

The same handler runs inside a test without a port:

```ts
import { createSandbox } from "@senly/sandbox";

const sandbox = createSandbox({
	callbackDelayMs: 0,
	deliver: (request) => app.fetch(request),
});
const response = await sandbox.fetch(
	new Request(
		"http://sandbox/oauth/v1/generate?grant_type=client_credentials",
		{
			headers: { authorization: `Basic ${btoa("key:secret")}` },
		},
	),
);
await sandbox.callbacksSettled();
sandbox.close();
```

`createSandbox` takes `now` (a clock to move time in tests), `deliver`, `random`, `callbackDelayMs`, `callbackRetryDelaysMs` and `passkey`. `serve` from `@senly/sandbox/server` starts the HTTP server on Bun or Node.

## Not covered yet

B2C, Account Balance, Transaction Status, Reversal, C2B and Pull answer 404 for now.

[pesa-playground](https://github.com/OmentaElvis/pesa-playground) is another local M-PESA sandbox, with a desktop phone simulator.
