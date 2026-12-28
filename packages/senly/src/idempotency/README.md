# Idempotency and Provider Replay

A client can retry a request, a provider can repeat a callback, and a worker
can check a payment again after a crash. Senly tracks these separately. An
idempotency key identifies a client request. A provider event identifies an
incoming notification. A verified transaction identifies the payment.

## Enforced Mechanisms

### Client requests

The database enforces a unique `(scope, key)` pair in `idempotency_records`.
[Request handling](./index.ts) compares the stored request hash with the
normalized fields that the route selects. A different payload under the same
key raises `IdempotencyKeyReuseError`.

| Record                           | Result for the same request                                            |
| -------------------------------- | ---------------------------------------------------------------------- |
| Missing                          | `claimIdempotencyRecord` claims the key before running the handler.    |
| Pending with an active lock      | The caller receives `409 IDEMPOTENCY_IN_PROGRESS`.                     |
| Pending with an expired lock     | A retry can take ownership if the stored `locked_until` still matches. |
| Completed                        | The caller receives the stored status and response body.               |
| Failed with a stored response    | The caller receives the stored error envelope.                         |
| Failed without a stored response | A retry can acquire the key again.                                     |

`findIdempotencyReplay` checks for an existing response without claiming the
key. A new claim has a five-minute lock by default. Renewal and takeover
change `locked_until`. Completion and failure writes must match the current
lock value. A worker that loses ownership cannot overwrite the new response.

`settleIdempotencyFailure` releases the claim for a `409` or a retry directive
of `after_wait` or `same_request`. For other errors it stores the public error
body and HTTP status. If that write fails, the caller receives the original
error and the pending lock can expire.

Records expire after 24 hours by default. A retry against an expired record
raises `IdempotencyRecordExpiredError` until the purge removes the row. The
`idempotency-record-purge` job runs every 15 minutes and removes up to 20
batches of 500 expired records per run.

### Provider events

Applications register [providers](../../../provider/README.md) by name in
`createSenly({ providers })`. Keep each registration name stable. A name
identifies the configured provider in callback routes and payment attempts.

[Callback handling](../payments/inbound/configured.ts) records events under
the unique [provider event key](../schema-registry/versions/2026-08-27/tables/provider-event-records.ts)
in `provider_event_records`.

| Column                | Value for a callback event                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `provider`            | Registration name                                                                                  |
| `provider_account_id` | Hash of the registration, provider ID, account, mode, merchant, test clock and callback route name |
| `event_id`            | Hash of the provider event ID, or a hash of the encoded payload when the provider supplies no ID   |

Senly compares the payload hash on a duplicate key. A matching event that
Senly already processed or ignored needs no further work. A retry can resume
an unfinished event. A different payload under the same event key returns
`409`. Conflicting transfer details can also flag a receipt for review.

## Callback Authenticity

The registry matches the HTTP method and path. Each provider verifies its
event and validation requests before its handler runs. A browser return URL
cannot confirm a charge.

| Payment             | Evidence                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Daraja phone prompt | The Daraja integration checks the source IP and callback token. It compares the callback with the accepted prompt and the STK query result. A confirmation without a receipt number requires reconciliation. |
| Daraja Paybill      | With `DARAJA_C2B_ENABLED=true`, Senly records confirmations for review. Set `DARAJA_C2B_VERIFICATION=pull` on a Paybill account with Pull access to verify receipts and recover missing confirmations.       |
| Paystack checkout   | The provider checks the webhook signature. A charge notification identifies the transaction to verify with Paystack.                                                                                         |

For a [configured charge](../payments/configured-charge.ts), Senly gathers
evidence for the same operation, provider account and payment reference.
It queries the provider before settlement. A timeout during submission can
leave the outcome unknown. The original attempt and its reference remain
available for reconciliation.

## Redis Coordination Boundary

In intake mode, Senly queues encrypted provider events in Redis while the
database is unavailable for normal writes. Replay requires a ready server,
the same secret, a matching provider registration and account, and the
original event route. The replay handler checks the mode, merchant and test
clock before it stores the event.

Queue delivery can repeat. A worker that receives the same event again uses
the stored event and payment state to decide what remains to do.

## Important Boundaries

Two different idempotency keys can target the same payment. During
[settlement](../payments/configured-settlement.ts), Senly locks the payment
records and checks the account, references, amount and currency against the
saved attempt and intent.

A verified charge uses a separate `provider.payment` record. Its key combines
the provider ID, a scope for the account, mode, merchant and test clock, and
the hash of the transaction ID. Two registrations for the same provider
account cannot claim the same transaction twice in that scope.

A matching repeat of a settled charge adds no credit. If the attempt no
longer belongs to the active checkout or the intent already received money,
Senly can hold the new receipt as `NEEDS_REVIEW`. An eligible late charge on
an expired one-time checkout can trigger an automatic refund. A late callback
alone does not reopen a failed or canceled payment.

The settlement transaction records the payment changes and domain events
before post-commit effects run. Those effects must tolerate retries.
