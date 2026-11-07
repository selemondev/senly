# Payments (M-Pesa / Daraja) standards

Last checked: 2026-11-05

Scope: the Daraja client and callback handling in `packages/senly/src/providers/daraja`, the callback routes in `packages/senly/src/api/routes/payment-intents/index.ts` and `packages/senly/src/api/routes/providers/daraja-c2b.ts`, the payment and refund workers, and the Daraja error registry in `packages/errors/src/providers/daraja`. Callback authenticity, rate limits and secrets are in `docs/standards/security.md`.

Only Safaricom-owned pages are sources. The Daraja portal renders client-side; every page below was rendered in a headless browser on 2026-11-05 and its text read in full. No page carries a version number or date, so "Daraja 3.0 portal (fetched 2026-11-05)" is the version. A rule marked UNVERIFIED could not be confirmed on any Safaricom page.

## Sources

| Source                                        | Version / edition                                              | URL                                                         | How currency was confirmed                                                                                                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daraja: Getting Started                       | Daraja 3.0 portal, live page                                   | https://developer.safaricom.co.ke/apis/GettingStarted       | Rendered 2026-11-05. Callback IP list, security-credential algorithm, "server unavailable" behaviour.                                                                                         |
| Daraja: Authorization (OAuth)                 | Daraja 3.0 portal; endpoint `oauth/v1/generate`                | https://developer.safaricom.co.ke/apis/Authorization        | Rendered 2026-11-05.                                                                                                                                                                          |
| Daraja: M-Pesa Express Simulate (STK Push)    | Daraja 3.0 portal; endpoint `mpesa/stkpush/v1/processrequest`  | https://developer.safaricom.co.ke/apis/MpesaExpressSimulate | Rendered 2026-11-05, all tabs (Overview, Getting Started, Integration Steps, Go live, How To, Support/FAQs).                                                                                  |
| Daraja: M-Pesa Express Query (STK Push Query) | Daraja 3.0 portal; endpoint `mpesa/stkpushquery/v1/query`      | https://developer.safaricom.co.ke/apis/MpesaExpressQuery    | Rendered 2026-11-05, "API Documentation" and "Error" tabs.                                                                                                                                    |
| Daraja: Customer To Business (C2B)            | Daraja 3.0 portal; endpoint `mpesa/c2b/v2/registerurl`         | https://developer.safaricom.co.ke/apis/CustomerToBusiness   | Rendered 2026-11-05 including FAQs (v1 vs v2).                                                                                                                                                |
| Daraja: Transaction Status                    | Daraja 3.0 portal; endpoint `mpesa/transactionstatus/v1/query` | https://developer.safaricom.co.ke/apis/TransactionStatus    | Rendered 2026-11-05 including FAQs.                                                                                                                                                           |
| Daraja: Reversals                             | Daraja 3.0 portal; endpoint `mpesa/reversal/v1/request`        | https://developer.safaricom.co.ke/apis/Reversal             | Rendered 2026-11-05 including FAQs.                                                                                                                                                           |
| Daraja: Pull Transactions                     | Daraja 3.0 portal; endpoint `pulltransactions/v1/register`     | https://developer.safaricom.co.ke/apis/PullTransaction      | Rendered 2026-11-05 including FAQs.                                                                                                                                                           |
| Daraja: Business To Customer (B2C)            | Daraja 3.0 portal                                              | https://developer.safaricom.co.ke/apis/BusinessToCustomer   | Rendered 2026-11-05. Read only for its ResultCode table (shared M-PESA core codes).                                                                                                           |
| Daraja: Account Balance                       | Daraja 3.0 portal                                              | https://developer.safaricom.co.ke/apis/AccountBalance       | Rendered 2026-11-05. Read only for its generic API error-code table (15, 17, 18, 20, 21, 24, 25, 26, 1000000xx).                                                                              |
| Daraja: FAQs                                  | Daraja 3.0 portal                                              | https://developer.safaricom.co.ke/faqs                      | Rendered 2026-11-05; each question expanded.                                                                                                                                                  |
| RFC 9110 HTTP Semantics                       | June 2022, Internet Standard                                   | https://www.rfc-editor.org/rfc/rfc9110                      | Getting Started cites RFC 2616. `rfc2616.json` on rfc-editor.org: obsoleted by RFC 7230–7235; `rfc7231.json`: obsoleted by RFC 9110; `rfc9110.json`: not obsoleted, not updated (2026-11-05). |

## Checklist

### Authorization (OAuth token)

- The token is fetched with `GET /oauth/v1/generate?grant_type=client_credentials` and `Authorization: Basic base64(consumerKey:consumerSecret)`; every other Daraja call is `POST` with `Authorization: Bearer <token>` and `Content-Type: application/json`. — https://developer.safaricom.co.ke/apis/Authorization (Daraja 3.0, fetched 2026-11-05)
- A token lives 3600 s (`expires_in` 3599 in the sample); refresh before expiry. — https://developer.safaricom.co.ke/apis/Authorization (Daraja 3.0, fetched 2026-11-05)
- Each new token request invalidates the previous token, so all processes sharing one consumer key share one token. — https://developer.safaricom.co.ke/apis/Authorization (Daraja 3.0, fetched 2026-11-05, FAQ "Can I generate multiple tokens?")
- `400.008.01` means wrong authorization type (not Basic); `400.008.02` means wrong grant type. — https://developer.safaricom.co.ke/apis/Authorization (Daraja 3.0, fetched 2026-11-05)

### STK Push request (M-Pesa Express Simulate)

- Body fields: `BusinessShortCode`, `Password`, `Timestamp`, `TransactionType`, `Amount`, `PartyA`, `PartyB`, `PhoneNumber`, `CallBackURL`, `AccountReference`, `TransactionDesc`; all except `TransactionDesc` are mandatory. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `Password` = base64(`BusinessShortCode` + passkey + `Timestamp`), and the shortcode and timestamp in the body equal the ones in the password, else `500.001.1001` "Wrong credentials". — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `Timestamp` format is `YYYYMMDDHHmmss`. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- Timestamp time zone: UNVERIFIED — no Safaricom page states the zone; the repo uses Africa/Nairobi (UTC+3).
- `TransactionType` is `CustomerPayBillOnline` for a paybill and `CustomerBuyGoodsOnline` for a till; for a till, `BusinessShortCode` is the HO/store number and `PartyB` the till number. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `PartyA` and `PhoneNumber` use the format `2547XXXXXXXX`. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `AccountReference` is at most 12 characters, alphanumeric, and is shown to the customer on the prompt. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `TransactionDesc` is at most 13 characters. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- A reference longer than 12 characters is rejected or mapped to a stored short reference before the call, so two intents never share one truncated reference. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `Amount` is at least KES 1 and at most KES 250,000 per transaction; customer daily value limit KES 500,000; maximum customer balance KES 500,000. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05, FAQ "transaction limits")
- `Amount` is sent as a whole number of shillings. UNVERIFIED for STK — the STK page says only "Numeric" with sample `"1"`; the C2B page says "Only whole numbers are supported" for `TransAmount`.
- Production `CallBackURL` is public HTTPS, reachable from the internet, not behind a firewall. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05, FAQ "not receiving callbacks"); https://developer.safaricom.co.ke/faqs (fetched 2026-11-05)
- Wait at least 1 minute between STK requests to the same subscriber; an overlapping request returns `500.001.1001` "Unable to lock subscriber, a transaction is already in process". — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- STK Push has no merchant idempotency key; no Safaricom page documents safe resend. After an unknown outcome, query (STK Query or Transaction Status) before sending another prompt. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05: "secondary reconciliation mechanism when Callbacks are not received")

### STK Push acknowledgement

- Success acknowledgement: `ResponseCode "0"` plus `MerchantRequestID`, `CheckoutRequestID`, `ResponseDescription`, `CustomerMessage`; any other `ResponseCode` is an error and no prompt was sent. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `CheckoutRequestID` (and `MerchantRequestID`) are stored before the call returns to the caller; they are the keys that match the callback and the query. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05: "Same as in the initial request response")
- The acknowledgement means "accepted for processing" only; the payment result arrives asynchronously. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05: "This API is asynchronous")

### HTTP error codes (STK Push and shared)

- Error bodies are `{ requestId, errorCode, errorMessage }`; the code is read from `errorCode`, not from the HTTP status. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `400.002.02` "Bad Request – Invalid XXXX" (HTTP 400): a named field is invalid; fix the payload, do not retry unchanged. A wrong `Content-Type` also produces "Invalid BusinessShortCode". — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `404.001.03` "Invalid Access Token" (HTTP 404): get a new token and retry once. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05); https://developer.safaricom.co.ke/apis/Reversal (fetched 2026-11-05)
- `400.003.01` "Invalid Access Token" (HTTP 400) on C2B and Transaction Status, and `401.002.01` on Account Balance, mean the same as `404.001.03`. — https://developer.safaricom.co.ke/apis/CustomerToBusiness, https://developer.safaricom.co.ke/apis/TransactionStatus, https://developer.safaricom.co.ke/apis/AccountBalance (fetched 2026-11-05)
- `404.001.01` "Resource not found" and `405.001` "Method Not Allowed" are configuration errors (wrong endpoint or not `POST`). — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `500.001.1001` (HTTP 500) has three documented meanings, told apart only by `errorMessage`: "Merchant does not exist" (wrong shortcode, do not retry), "Wrong credentials" (bad password/passkey, do not retry), "Unable to lock subscriber…" (wait ≥ 1 minute, then retry). — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `500.003.02` has two meanings: "System is busy. Please try again in few minutes" and "Spike Arrest Violation" (TPS limit); both are retried later with backoff. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `500.003.03` "Quota Violation" (HTTP 500): request-count limit exceeded; slow down. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `500.003.1001` "Internal Server Error" (HTTP 500): server-side failure; on C2B register the same code also means "Urls are already registered" and "Duplicate notification info". — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate, https://developer.safaricom.co.ke/apis/CustomerToBusiness (fetched 2026-11-05)
- `400.002.05` "Invalid Request Payload", `400.003.02` "Bad Request", `404.003.01` "Resource not found", `404.001.04` "Invalid Authentication Header" appear on C2B, Transaction Status and STK Query pages. — https://developer.safaricom.co.ke/apis/TransactionStatus, https://developer.safaricom.co.ke/apis/MpesaExpressQuery (fetched 2026-11-05)
- "Invalid API call as no apiproduct match found" means the API product is not enabled on the Daraja app. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)

### STK callback

- Body is `{ Body: { stkCallback: { MerchantRequestID, CheckoutRequestID, ResultCode, ResultDesc, CallbackMetadata? } } }`; `ResultCode` is numeric. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `ResultCode 0` is success; any other value is error or failure. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- `CallbackMetadata.Item` (array of `{ Name, Value }`) exists only on success and carries `Amount` (decimal), `MpesaReceiptNumber`, `TransactionDate` (numeric `YYYYMMDDHHmmss`), `PhoneNumber` (numeric) and optionally `Balance`; items are read by `Name`, not by position. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)
- The callback `Amount` and the matched `CheckoutRequestID` are checked against the stored intent before it is applied. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (Daraja 3.0, fetched 2026-11-05)

### STK ResultCodes

- `0` "The service request is processed successfully." — https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- `1032` "Request cancelled by user" is a final failure. — https://developer.safaricom.co.ke/apis/MpesaExpressSimulate, https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- `0` and `1032` are the only STK ResultCodes Safaricom documents; every other STK code is handled as "unknown" unless confirmed. — https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- `1037` (customer unreachable / no response): UNVERIFIED — not on any Safaricom STK page.
- `1` for STK (insufficient customer funds): UNVERIFIED — Safaricom documents `1` only on B2C and Reversal pages, where it means "The balance is insufficient" for the business shortcode.
- `2001` for STK (wrong PIN): UNVERIFIED — Safaricom documents `2001` only on B2C, Reversal, Business Pay Bill and Buy Goods pages, where it means "The initiator information is invalid" (API user credentials).
- `1025`, `1019`, `1001`, `9999`, `4999` for STK: UNVERIFIED — not on any Safaricom page.
- `17` "Internal Failure", `26` "Traffic blocking condition in place", `100000001` "The system is overload", `100000002` "Throttling error", `100000011` "Exceed the limitation of request rate" are M-PESA API codes; 17 and 26 and the `1000000xx` group are temporary, not customer failures. — https://developer.safaricom.co.ke/apis/AccountBalance (Daraja 3.0, fetched 2026-11-05)
- `2`, `3`, `4`, `8` are limit-rule declines (below minimum, above maximum, daily limit, maximum balance); `2028` "not permitted according to product assignment"; `8006` "security credential is locked"; `SFC_IC0003` "The operator does not exist". — https://developer.safaricom.co.ke/apis/BusinessToCustomer (Daraja 3.0, fetched 2026-11-05; B2C context, STK use UNVERIFIED)

### STK Push Query

- Request: `BusinessShortCode`, `Password`, `Timestamp`, `CheckoutRequestID`; same password rule as STK Push. — https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- Response: `ResponseCode`, `ResponseDescription`, `MerchantRequestID`, `CheckoutRequestID`, `ResultCode`, `ResultDesc`; both codes are strings in the sample (`"0"`). — https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- `ResponseCode "0"` means the query was accepted; only then is `ResultCode` the payment outcome. A non-zero `ResponseCode` says nothing about the payment. — https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- The query response carries no `MpesaReceiptNumber` or `Amount`. — https://developer.safaricom.co.ke/apis/MpesaExpressQuery (Daraja 3.0, fetched 2026-11-05)
- Query error bodies (`500.001.1001` "The transaction is being processed" and similar): UNVERIFIED — the Error tab lists only `404.001.04`, `400.002.05`, `400.003.01`.

### Callbacks that repeat or never arrive

- A callback can never arrive: if the merchant server is unavailable, the API Gateway logs a 503 and discards the result. Every pending payment has a fallback query path. — https://developer.safaricom.co.ke/apis/GettingStarted (Daraja 3.0, fetched 2026-11-05)
- Use Transaction Status as the secondary reconciliation path when callbacks are not received. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- Use Pull Transactions to recover missed C2B notifications within 48 hours. — https://developer.safaricom.co.ke/apis/PullTransaction (Daraja 3.0, fetched 2026-11-05)
- Whether Daraja ever resends a callback: UNVERIFIED — no Safaricom page says callbacks are retried or delivered once. Handlers are idempotent on `CheckoutRequestID` / `TransID` / `OriginatorConversationID` regardless.
- `ResultType 1` on Result callbacks means "waiting for further messages"; only `ResultType 0` is a completed result. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- Callback order and delay: UNVERIFIED — no Safaricom page states a maximum delay or ordering; the Transaction Status page says only that callbacks can be "delayed".
- STK prompt expiry time on the handset: UNVERIFIED — not on any Safaricom page.

### C2B register, validation and confirmation

- Register with `POST mpesa/c2b/v2/registerurl` and body `{ ShortCode, ResponseType, ConfirmationURL, ValidationURL }`; success is `ResponseCode "0"`. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- `ResponseType` is exactly `Completed` or `Cancelled` (sentence case); it is the action M-PESA takes when the validation URL is unreachable or late. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- Production registration is one-time; changing URLs needs deletion (Self Services, URL Management) and re-registration; `500.003.1001` "Urls are already registered" otherwise. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- Callback URLs contain none of `M-PESA`, `mpesa`, `Safaricom`, `exe`, `exec`, `cmd`, `sql`, `query` in any case, and do not use public URL testers (ngrok, mockbin, requestbin) in production. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05); https://developer.safaricom.co.ke/faqs (fetched 2026-11-05)
- Production C2B URLs are HTTPS; sandbox allows HTTP. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- External validation is off by default and must be enabled by Safaricom on request (about 6 hours); code works with and without validation calls. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- The validation URL responds within about 8 seconds. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- Accept with `{ "ResultCode": "0", "ResultDesc": "Accepted" }`; reject with `{ "ResultCode": "<C2B code>", "ResultDesc": "Rejected" }`; optional `ThirdPartyTransID` comes back on the confirmation. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- Reject codes: `C2B00011` Invalid MSISDN, `C2B00012` Invalid Account Number, `C2B00013` Invalid Amount, `C2B00014` Invalid KYC Details, `C2B00015` Invalid Short code, `C2B00016` Other Error; the code chosen matches the reason. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- Validation and confirmation bodies carry `TransactionType`, `TransID`, `TransTime` (`YYYYMMDDHHmmss`), `TransAmount`, `BusinessShortCode`, `BillRefNumber` (up to 20 characters, paybill only), `InvoiceNumber`, `OrgAccountBalance` (blank on validation), `ThirdPartyTransID`, `MSISDN`, `FirstName`, `MiddleName`, `LastName`; all values are strings. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- On C2B v2 `MSISDN` is masked (`2547 ***** 126`); on v1 it is a SHA-256 hash; neither identifies the payer's full number. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05, FAQ 3)
- `TransID` is the unique M-PESA transaction id and the dedupe key for confirmations. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)
- A payment is complete without any confirmation when no URLs are registered, or when validation is unreachable and `ResponseType` is `Completed`; reconciliation does not rely on confirmations alone. — https://developer.safaricom.co.ke/apis/CustomerToBusiness (Daraja 3.0, fetched 2026-11-05)

### Pull Transactions

- Register once with `POST pulltransactions/v1/register` and `{ ShortCode, RequestType: "Pull", NominatedNumber, CallBackURL }`; production shortcodes only; `1000` registered, `1001` already registered. — https://developer.safaricom.co.ke/apis/PullTransaction (Daraja 3.0, fetched 2026-11-05)
- Query with `{ ShortCode, StartDate, EndDate, OffSetValue }` (dates `YYYY-MM-DD HH:mm:ss`); `ResponseCode "1000"` with rows, `"1001"` no rows; page with `OffSetValue`. — https://developer.safaricom.co.ke/apis/PullTransaction (Daraja 3.0, fetched 2026-11-05)
- Query endpoint path `pulltransactions/v1/query`: UNVERIFIED — the page shows only the register URL.
- Only C2B transactions from the last 48 hours can be pulled. — https://developer.safaricom.co.ke/apis/PullTransaction (Daraja 3.0, fetched 2026-11-05, FAQ 1 and 3)
- Pull rows use different names and types than C2B callbacks (`transactionId`, `trxDate` ISO 8601 UTC, `msisdn` number, `billreference`, `amount` decimal string). — https://developer.safaricom.co.ke/apis/PullTransaction (Daraja 3.0, fetched 2026-11-05)

### Transaction Status

- Request: `Initiator`, `SecurityCredential`, `CommandID: "TransactionStatusQuery"`, `TransactionID` (receipt) or `OriginalConversationID`, `PartyA`, `IdentifierType: "4"` (shortcode), `ResultURL`, `QueueTimeOutURL`, `Remarks` (≤ 100), `Occasion` (≤ 100, optional). — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- The sample body spells the field `QueueTimeOutURL`; the parameter table spells it `QueueTimeoutURL`. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- Acknowledgement: `{ OriginatorConversationID, ConversationID, ResponseCode, ResponseDescription }`; `ResponseCode "0"` means accepted; the status arrives later on `ResultURL`. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- Result: `{ Result: { ConversationID, OriginatorConversationID, ResultCode, ResultDesc, ResultType, TransactionID, ReferenceData, ResultParameters.ResultParameter[] } }`; `ResultParameter` keys include `ReceiptNo`, `TransactionStatus`, `Amount`, `DebitPartyName`, `InitiatedTime`, `FinalisedTime`. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- `ResultParameter` and `ReferenceItem` may be one object or an array. — https://developer.safaricom.co.ke/apis/TransactionStatus, https://developer.safaricom.co.ke/apis/BusinessPayBill (fetched 2026-11-05)
- `ResultCode` is a string of up to 10 characters (the sample sends a number); parse both forms. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- Result codes: `0` Success, `SFC_IC0003` "The operator does not exist". — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- Transaction states: Initiated, Authorized / Pending Authorized, then final Cancelled, Declined, Completed or Expired; only a final state settles a payment. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05, FAQ "different transaction statuses")
- A `TransactionStatus` value of `Reversed`: UNVERIFIED — not in Safaricom's list of statuses.
- Works for C2B, B2B, B2C, IMT and Reversal transactions. — https://developer.safaricom.co.ke/apis/TransactionStatus (Daraja 3.0, fetched 2026-11-05)
- The initiator needs the "Transaction Status query ORG API" role; initiator passwords expire after 90 days; repeated bad credentials lock them (`8006`). — https://developer.safaricom.co.ke/apis/TransactionStatus, https://developer.safaricom.co.ke/apis/Reversal (fetched 2026-11-05)
- `SecurityCredential` = base64(RSA-encrypt(initiator password) with the environment's M-PESA public certificate, PKCS #1 v1.5 padding, not OAEP). — https://developer.safaricom.co.ke/apis/GettingStarted (Daraja 3.0, fetched 2026-11-05)

### Reversal

- Request: `Initiator`, `SecurityCredential`, `CommandID: "TransactionReversal"`, `TransactionID` (receipt to reverse), `Amount`, `ReceiverParty` (shortcode), `RecieverIdentifierType: "11"` (Safaricom's spelling), `ResultURL`, `QueueTimeOutURL`, `Remarks` (2–100 characters); all required. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05)
- Reversal reverses C2B transactions, including M-Pesa Express (STK) payments; B2C reversals are manual on the M-PESA portal. — https://developer.safaricom.co.ke/apis/Reversal, https://developer.safaricom.co.ke/apis/MpesaExpressSimulate (fetched 2026-11-05)
- Acknowledgement `ResponseCode "0"` means accepted; success is known only from `ResultCode 0` on `ResultURL`. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05, FAQ)
- Result `ResultCode` may be a number (`0`) or a string (`"R000002"`); the parser accepts both. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05)
- Result codes: `0` success; `R000001` "The transaction has already been reversed"; `R000002` "The OriginalTransactionID is invalid"; `11` DebitParty invalid state; `21` initiator lacks the Org Reversals Initiator role; `2001` initiator information invalid; `2006` declined due to account rule; `2028` not permitted by product assignment; `8006` security credential locked; `1` balance insufficient. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05)
- `R000001` and `R000002` map to distinct outcomes: `R000001` means the M-PESA transaction is already reversed; `R000002` means the receipt is wrong or unknown. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05)
- Successful Result parameters include `OriginalTransactionID`, `Amount`, `TransCompletedTime`, `Charge`, `CreditPartyPublicName`, `DebitPartyPublicName`, `DebitAccountBalance`. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05)
- Reversal HTTP errors: `404.001.03`, `400.002.02`, `404.001.01`, `500.001.1001`, `500.003.02`, `500.003.03`. — https://developer.safaricom.co.ke/apis/Reversal (Daraja 3.0, fetched 2026-11-05)
- `QueueTimeOutURL` receives a notice when the request times out in the M-PESA queue; its body format: UNVERIFIED — no Safaricom page shows a timeout payload.

### Callback source

- Accept callbacks only from 196.201.214.200, 196.201.214.206, 196.201.213.114, 196.201.214.207, 196.201.214.208, 196.201.213.44, 196.201.212.127, 196.201.212.138, 196.201.212.129, 196.201.212.136, 196.201.212.74, 196.201.212.69. — https://developer.safaricom.co.ke/apis/GettingStarted (Daraja 3.0, fetched 2026-11-05)
- Callback signatures or tokens issued by Safaricom: none documented; no Safaricom page describes signing callbacks. — https://developer.safaricom.co.ke/apis/GettingStarted (Daraja 3.0, fetched 2026-11-05)

## Project decisions

- Endpoints: `/oauth/v1/generate`, `/mpesa/stkpush/v1/processrequest`, `/mpesa/stkpushquery/v1/query`, `/mpesa/c2b/v2/registerurl`, `/mpesa/c2b/v2/simulate`, `/mpesa/transactionstatus/v1/query`, `/mpesa/reversal/v1/request`, `/pulltransactions/v1/register`, `/pulltransactions/v1/query`. — `packages/senly/src/providers/daraja/client.ts`, `packages/senly/src/providers/daraja/constant.ts`
- STK payload: `TransactionType: "CustomerPayBillOnline"` only; `PartyB` = `BusinessShortCode` = `DARAJA_BUSINESS_SHORT_CODE`; `AccountReference` cut with `.slice(0, 12)`; `TransactionDesc` defaults to "Payment" and is cut with `.slice(0, 13)`. — `packages/senly/src/providers/daraja/client.ts`
- Amount: minor units are converted with `Math.ceil(minor / 100)` (whole shillings, rounded up). — `packages/senly/src/payments/money-scale.ts`
- Phone: normalized to 12 digits `254…`, else `400.002.02`. — `packages/senly/src/providers/daraja/utils/index.ts`
- Password and timestamp: `base64(ShortCode + PassKey + Timestamp)`; timestamp `YYYYMMDDHHmmss` in fixed UTC+3. — `packages/senly/src/providers/daraja/utils/index.ts`, `packages/senly/src/providers/daraja/time.ts`
- OAuth token: one per consumer key, shared through Redis (`daraja:oauth:<sha256 of key>:token`) with a refresh lease that lives 30 s so one process refreshes at a time; a process that finds the lease held waits up to 10 s for the shared token, then fails with `[TOKEN_FETCH_FAILURE]` without starting its local cooldown; each process also caches it in a module variable; fixed 1 h TTL (the response `expires_in` is ignored); refreshed 10 min before expiry; concurrent callers share one fetch; 5 s timeout and up to 3 retries on `408, 409, 425, 429, 500, 502, 503, 504`; fetching a token, lease wait included, stops after 28 s (the breaker timeout minus 2 s) with `[TOKEN_FETCH_FAILURE]`; after a failure a 30 s cooldown (shared through Redis) serves the cached token until 60 s before expiry; a call answered with HTTP 401, `400.003.01`, `401.002.01` or `404.001.03` drops that token and is sent once more with a fresh one when the fresh token arrives within 28 s of the call's start, else the rejection is returned as is. — `packages/senly/src/providers/daraja/constant.ts`, `packages/senly/src/utils/fetch.ts`
- API calls: a 30 s request timeout that starts once the token is in hand and covers the request to Daraja and, after a token rejection, the token refresh and one resend; no other in-call retry; the payment queue retries jobs (`attempts: 3`, `backoffDelay: 10_000`, `jitter: 0.5`); the opossum breaker `provider:daraja` times out at 30 s, token fetch included, and token failures count toward opening it. — `packages/senly/src/providers/daraja/client.ts`, `packages/senly/src/queue/constant.ts`, `packages/senly/src/circuit-breaker/index.ts`
- HTTP error handling: `errorCode` is read from the body; `400.002.02` on a non-phone field becomes `400.002.05`; `500.001.1001` with "Wrong credentials" or "Merchant does not exist" becomes `400.008.01` (`invalid_credentials`); a missing code falls back to the HTTP status, then `500.003.1001`; an unparseable success body is 502 `DARAJA_INVALID_RESPONSE`. A failure raised before the request is sent (token fetch `[TOKEN_FETCH_FAILURE]`, breaker `EOPENBREAKER` or `ESEMLOCKED`, request validation, callback URL, security credential) is a definitive rejection, and so is a token rejection returned unresent because the fresh token missed the 28 s mark; a breaker `ETIMEDOUT` and a request timeout stay an unknown outcome. — `packages/senly/src/providers/daraja/client.ts`, `packages/senly/src/providers/daraja/initiation-outcome.ts`, `packages/senly/src/utils/fetch.ts`
- Error registry: Daraja codes map to canonical codes (`1032` → `transaction_cancelled`, `1037` → `customer_unreachable`, `2001` → `invalid_pin`, `1` → `insufficient_funds`, `500.003.02` → `provider_unavailable`, `500.003.03` → `rate_limit_exceeded`, `400.003.01` and `404.001.03` → `invalid_access_token`, `400.002.02` → `invalid_phone_number`, `1001` and `500.001.1001` → `transaction_in_progress`); unmapped codes become `unknown_error`; reversal codes `1`, `2001`, `8006` have their own map. — `packages/errors/src/providers/daraja/error-codes.ts`
- STK final failures: `"1","2","3","4","8","17","1019","1025","1032","1037","2001","2028","8006","SFC_IC0003"`; any other non-zero query result is pending and retried. — `packages/senly/src/providers/daraja/stk-result-codes.ts`, `packages/senly/src/payments/providers/daraja-provider.ts`
- STK settlement: every callback is confirmed with STK Push Query (retries at 30 s, 2 min, 5 min, 15 min); a query with `ResponseCode !== "0"` counts as unavailable and is retried (30 s, 60 s, 120 s). — `packages/senly/src/queue/workers/worker.ts`
- Missing callbacks: `payment-status-poll` runs every 30 s on intents untouched for 5 min; `refund-status-sweep` runs every 5 min on refunds older than 30 min and never fails a refund by age alone. — `packages/senly/src/queue/scheduler.ts`, `packages/senly/src/queue/workers/worker.config.ts`, `packages/senly/src/payments/status-sweeper.ts`
- Callback routes: STK, Transaction Status and Reversal results (both `ResultURL` and `QueueTimeOutURL`) all post to `payment_intents/callback`; C2B uses `providers/daraja/c2b/validation` and `/confirmation`. — `packages/senly/src/providers/daraja/utils/index.ts`
- Result matching: a Transaction Status result is used only when its OriginatorConversationID was issued by this server (Redis, 24 h); a `Result` body is first matched as a reversal, and any unmatched `Result` falls through to `transaction_status_timeout`, which acknowledges and changes nothing. — `packages/senly/src/providers/daraja/status-query.ts`, `packages/senly/src/providers/daraja/process.ts`
- Reversal outcome: `result_code === 0` → `SUCCEEDED`, anything else → `FAILED`; `R000001` and `R000002` have no special handling. — `packages/senly/src/queue/workers/worker.ts`, `packages/senly/src/payments/providers/daraja-provider.ts`
- Reversal payload: `Remarks` and `Occasion` default to "Refund" and are cut to 100 characters; field names `RecieverIdentifierType` and `QueueTimeOutURL` as Safaricom spells them; Transaction Status sends `QueueTimeoutURL`. — `packages/senly/src/providers/daraja/client.ts`
- C2B validation: accepts only an open invoice found by `BillRefNumber` = invoice number with `TransAmount` equal to the whole-shilling amount due; rejects wrong shortcode `C2B00015`, missing or unknown reference `C2B00012`, invoice not open `C2B00014`, wrong amount `C2B00013`, default reject `C2B00016`. — `packages/senly/src/providers/daraja/process.ts`, `packages/senly/src/providers/daraja/contracts.ts`
- C2B confirmation: wrong shortcode is rejected as `short_code_mismatch`; a repeated `TransID` is a duplicate; the route answers `{ ResultCode: 0, ResultDesc: "Accepted" }`. — `packages/senly/src/providers/daraja/process.ts`, `packages/senly/src/api/routes/providers/daraja-c2b.ts`
- Transaction status mapping: `completed` → COMPLETED, `reversed` → REVERSED, `cancelled`/`canceled`/`declined`/`expired` → FAILED, anything else → no change. — `packages/senly/src/providers/daraja/process.ts` (`mapDarajaTransactionStatus`)
- Callback verification (IP allowlist, `?t=` token, STK Query confirmation, Pull API): recorded once in `docs/standards/security.md`.

## Conflicts

- Shortcode length: the STK Push page says `BusinessShortCode` is "5 to 6 digits"; the STK Query page says "5 to 7 digits"; the Transaction Status page says `PartyA` shortcode is "6-9 digits".
- Invalid-token code: the STK Push and Reversal pages say `404.001.03` (HTTP 404); the C2B, Transaction Status and STK Query pages say `400.003.01` (HTTP 400); Account Balance says `401.002.01`. The repo maps `400.003.01` and `404.001.03`, not `401.002.01`.
- `ResultCode` type on Result callbacks: the Transaction Status and Reversal tables say String (max 10); the Business Pay Bill table says Number; the samples send `0` (number), `"R000002"` (string) and `"0"` (string, Account Balance). The repo's `transactionStatusResultSchema` requires `z.number().int()` for `ResultCode` and `ResultType`, so a Reversal result with `R000001` or `R000002` fails to parse (`packages/senly/src/providers/daraja/contracts.ts`).
- `TransAmount`: the C2B parameter table says "Only whole numbers are supported"; the C2B sample sends `"5.00"` and Pull rows send decimals (`"168.00"`, `233.8`).
- Transaction Status `ResponseCode`: the parameter table gives samples `0 or 1 or 2001 or 21`; the response-code table lists only `0`.
- `QueueTimeOutURL` spelling: the Transaction Status sample uses `QueueTimeOutURL`, its parameter table `QueueTimeoutURL`; the Reversal page uses `QueueTimeOutURL` throughout. The repo sends `QueueTimeoutURL` for Transaction Status.
- HTTP status use: Getting Started says the APIs follow RFC 2616 (now obsoleted by RFC 9110). RFC 9110 §15.6 defines 5xx as server errors, but Daraja returns HTTP 500 for client mistakes such as "Merchant does not exist" and "Wrong credentials" (`500.001.1001`) and for quota violations (`500.003.03`) where RFC 9110 / RFC 6585 use 429.
- Token sharing: the Authorization FAQ says each token request invalidates the previous one. The repo shares one token per consumer key through Redis; an app that runs a second Daraja integration with the same key outside Senly still invalidates Senly's token, which Senly recovers from with one retry.
- Reference length: Safaricom caps `AccountReference` at 12 and `TransactionDesc` at 13 characters. The repo truncates both silently instead of rejecting or mapping, so two intents can show the same truncated reference.
- `Occasion` on Reversal: Safaricom's Reversal request and parameter table list no `Occasion` field; the repo sends one.
- `500.001.1001`: Safaricom gives it three meanings told apart by `errorMessage` (one retryable after 1 minute); the repo sends the locked-subscriber meaning to `transaction_in_progress` (wait 60 seconds) and the two credential meanings to `invalid_credentials`.
