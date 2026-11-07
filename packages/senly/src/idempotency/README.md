# Idempotency and Provider Replay

Senly is self-hosted. The user's runtime owns the database, Redis, queues,
callbacks, reconciliation, and provider state. Redis/BullMQ can reduce duplicate
work, but the database is the durable source of truth.

Daraja is currently Senly's only supported payment provider. Internal provider
identity is always `PaymentProviders.DARAJA`; `mpesa` strings remain only at the
Daraja API boundary where Safaricom's endpoint paths or payload field names
require them.

## Enforced Mechanisms

| Guarantee                                         | Enforcement                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate request protection                      | `idempotency_records` has a portable unique `(scope, key)` constraint. `acquireIdempotencyRecord` inserts `pending` first and maps duplicate inserts to replay, in-progress, or key-reuse errors. Routes call `claimIdempotencyRecord`, which runs the handler only for an acquired record: a completed key replays its stored response, a pending key returns a retryable `409 IDEMPOTENCY_IN_PROGRESS`, and a failed key replays the error response the first request returned. |
| Failed request replay                             | `settleIdempotencyFailure` stores the error envelope and HTTP status the client received, never the driver message, SQL or bound values. A `409` conflict, or an error whose `agent.retry` is `after_wait` or `same_request`, deletes the claim instead, so the same key runs again.                                                                                                                                                                                              |
| Expired record purge                              | The `idempotency-record-purge` job runs every 15 minutes and deletes records past `expires_at` (24 hours after creation), 500 per batch and at most 20 batches per run, through `idempotency_records_expires_at_idx`.                                                                                                                                                                                                                                                             |
| Same key with different payload is rejected       | `hashIdempotencyRequest` hashes normalized meaningful fields selected by each route. `assertReusableRecord` compares the stored `request_hash` before replay.                                                                                                                                                                                                                                                                                                                     |
| Stuck request recovery                            | `idempotency_records.locked_until` (full-precision epoch ms) doubles as the ownership generation. A retry with the same scope/key/hash can reacquire an expired pending lock via an exact compare-and-set on `locked_until`, rotating the generation.                                                                                                                                                                                                                             |
| Completed request replay                          | `completeIdempotencyRecord` stores serialized response body and status. Completed duplicates return the cached response.                                                                                                                                                                                                                                                                                                                                                          |
| Stale owner cannot commit                         | Completion and failure are fenced on the current `locked_until` generation inside the same transaction as the resource write. After a legitimate takeover rotates the generation, a stale owner's completion fails and rolls the transaction back.                                                                                                                                                                                                                                |
| Duplicate Daraja callback protection              | `provider_event_records` has a portable unique `(provider, provider_account_id, event_id)` constraint. The stored provider value is `PaymentProviders.DARAJA`. Daraja callbacks extract CheckoutRequestID, ResultCode, MpesaReceiptNumber, amount, phone, and timestamp where available, then pass those fields through the shared provider-event fingerprint helper.                                                                                                             |
| Payment terminal transition happens once          | `handlePaymentCallback` runs inside `atomicStateChange` and calls `updatePaymentIntentStatusIfCurrent` with non-terminal allowed states only. Succeeded, failed, and canceled states are not mutated by normal callback handling.                                                                                                                                                                                                                                                 |
| No duplicate durable payment event                | Payment success/failure events are created inside the same `atomicStateChange` as the guarded state transition and use deterministic `generateEventIdempotencyKey(...)` keys. Duplicate callbacks return before creating a second event.                                                                                                                                                                                                                                          |
| No duplicate payment audit log                    | Payment callback audit logs are created in `afterEvent`, inside the same transaction as the payment event. Because `afterEvent` only runs when the guarded transition produced an event, duplicate callbacks do not create another payment audit log.                                                                                                                                                                                                                             |
| Redis callback/status coordination is best-effort | `withDuplicateWorkGuard` uses short TTL Redis keys to reduce duplicate in-flight callback and STK status-check work. It fails open when Redis is unavailable and never authorizes durable writes by itself.                                                                                                                                                                                                                                                                       |
| Queue dedupe is not the source of truth           | `enqueuePaymentCallback` deduplicates queued jobs on the provider event fingerprint (BullMQ `deduplication`) only as a best-effort duplicate-work reducer; once that job completes or fails, the same event can be queued again. The worker still checks durable provider event and payment state.                                                                                                                                                                                |
| STK accepted is not payment success               | `handlePaymentInitiation` stores CheckoutRequestID/MerchantRequestID metadata and leaves the payment in provider-pending/processing. Success requires a terminal callback or STK query result.                                                                                                                                                                                                                                                                                    |
| Ambiguous provider initiation is never terminal   | A transport failure after the provider may have accepted the operation records `provider_outcome_unknown` and never re-sends. A late STK acknowledgement is still stored, and a success callback for an unrecorded CheckoutRequestID is matched to the one unconfirmed intent with the same phone and amount, then verified with an STK query. With no prompt recorded after 5 minutes, the status poll fails the intent through the callback path so collection can retry.       |
| Reconciliation uses the same transition path      | `handlePaymentStatusCheck` converts terminal STK query results into the same payment callback job shape, so the worker applies the same provider-event and current-state guards.                                                                                                                                                                                                                                                                                                  |

## Callback Authenticity

Daraja does not sign callbacks. Every inbound route checks the source IP against
Safaricom's published list, and nothing settles from a payload alone:

| Callback                  | Checks before any state change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STK result                | `processStkCallback` needs the CheckoutRequestID and the MerchantRequestID stored at push time to name the same intent. The job carries `verify_with_provider`, so the worker checks amount and phone, then asks Daraja's STK Push Query. It settles only when Daraja agrees and queues Daraja's own result when it disagrees. When Daraja has no answer yet, the job runs again after 30 s, 2 min, 5 min and 15 min, then drops the payload; status checks still settle the intent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| C2B confirmation          | The BusinessShortCode must be the configured one. A live confirmation settles nothing itself. With Pull configured (`DARAJA_PULL_NOMINATED_NUMBER`), a job finds its TransID in Pull and settles from the Pull row. Without Pull, a job sends a Daraja Transaction Status query for the TransID at 0 s, 30 s, 2.5 min, 12.5 min, 22.5 min, 1 h, 6 h and 20 h until a Result settles it; the payment settles when a Result reports that receipt Completed for this shortcode, at the Result's amount. With no Result by 22.5 min, or with no Pull and no Transaction Status initiator (`DARAJA_INITIATOR_NAME` plus a credential), the payment is stored as an unmatched receipt marked unverified and the server logs `DARAJA_C2B_VERIFICATION_UNAVAILABLE`; a later confirming Result sets that receipt to the Result's amount, clears the unverified mark and pays the invoice when the receipt matches it, and a payment still unsettled after the last query is logged as an error with its TransID and BillRefNumber. A Result that contradicts the payment (another receipt, a final status other than Completed, or a non-zero ResultCode other than an initiator error) stops the queries; the receipt stored at 22.5 min carries reason `contradicted_by_transaction_status`. With `NODE_ENV=development` and simulator deliveries, the payload settles after the invoice number and exact amount match. |
| Reversal result           | The OriginatorConversationID must match the one Daraja returned when Senly requested the reversal, and so must the ConversationID when one was stored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Transaction status result | The OriginatorConversationID must belong to a status query Senly sent in the last 24 hours.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Requests from addresses outside Safaricom's list get `403` and count per source.
More than 10 rejections in 10 minutes block the source: it gets `429` until the
window frees a slot. Safaricom's addresses never count, so forged traffic cannot throttle
genuine callbacks. An unmatched STK callback still answers `200` so its response
reveals nothing.

An STK callback's MpesaReceiptNumber is stored as sent: STK Push Query confirms
the result, not the receipt. Set `DARAJA_CALLBACK_TOKEN_SECRET` so each STK
callback must carry a token signed for its intent.

## Redis Coordination Boundary

Redis coordination reduces duplicate in-flight work but is not treated as a
correctness boundary. Durable correctness still comes from transactional
database invariants, provider replay records, idempotency records, guarded state
transitions, deterministic event idempotency keys, audit logs, and durable unique
constraints.

The Redis duplicate-work guard is intentionally short-lived and best-effort. It
uses token-checked release so a stale worker does not delete a newer worker's
lease. Missing atomic Redis coordination primitives, release failures, lease
expiry, Redis eviction, and Redis restart are all treated as degraded
coordination, not payment failure.

A lease may expire while a worker is still running, a stale worker may resume
after a pause, Redis may restart, and two workers may both run the same logical
work. Those cases are acceptable because provider callback workers still enter
the database-backed provider replay and current-state guard path before any
durable mutation.

If Redis is unavailable, Senly logs degraded coordination mode and continues
through the database-backed path. Payment correctness must not depend on Redis
availability, Redis lease ownership, BullMQ dedupe, or lock expiry timing.

Status-check reconciliation jobs may skip an overlapping provider poll when a
short Redis lease is already held. That skip only reduces provider and queue
load; it does not record payment success/failure and does not imply a durable
mutation happened. Skips are logged as `outcome: "duplicate_work_skipped"` with
`coordination.mechanism: "redis"` and the lease key/reason.

## Important Boundaries

Idempotency keys protect retries of the same logical request. They do not lock a
resource against different operations. Resource invariants are protected by
transactional state guards such as `updatePaymentIntentStatusIfCurrent`,
deterministic durable event keys, and existing unique constraints on provider
references/receipts.

Provider event records detect callback replay, but they are not the only payment
invariant. The callback worker also uses a database transaction,
`atomicStateChange`, current-state guarded updates, deterministic event keys, and
the existing provider reference constraints.

BullMQ job IDs and Redis coordination reduce queue and worker churn during
callback storms, retry storms, and repeated reconciliation checks. They are not
replay records. Duplicate provider callbacks can still arrive simultaneously,
workers can crash after acquiring a Redis guard, and a guard can expire during
long processing. The durable record in `provider_event_records` remains the
authoritative replay signal.

Terminal payment states are immutable in normal callback handling:

- success after success is acknowledged/ignored by durable replay checks
- failure after success does not downgrade the payment
- success after failure does not silently flip to success
- corrections must be implemented as an explicit reconciliation/correction path,
  not hidden inside normal callback processing

Post-commit runtime effects are intentionally outside the mutation transaction.
They must be safe to retry and must not be the only place important durable state
is created. Payment durable state, provider replay records, domain events, and
transactional audit logs are persisted before post-commit effects run.
