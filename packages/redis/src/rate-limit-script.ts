/**
 * Atomically applies a sliding-window log limit to `KEYS[1]`.
 *
 * `ARGV` contains the current epoch time, window length, request limit, and a
 * unique request member, in that order. The script removes expired members,
 * stores admitted requests only, and refreshes the key TTL on every call.
 *
 * Returns `[admitted, count, remaining, resetAt]`. `admitted` is `0` or `1`;
 * `resetAt` is the earliest epoch millisecond when another request can pass if
 * no newer requests arrive.
 */
export const RATE_LIMIT_CONSUME_SCRIPT = `
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]
local windowStart = now - windowMs

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', windowStart)

local count = redis.call('ZCARD', KEYS[1])
local admitted = 0
if count < max then
  redis.call('ZADD', KEYS[1], now, member)
  count = count + 1
  admitted = 1
end

redis.call('PEXPIRE', KEYS[1], windowMs)

local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local reset = now + windowMs
if oldest[2] then
  reset = tonumber(oldest[2]) + windowMs
end

local remaining = max - count
if remaining < 0 then
  remaining = 0
end

return { admitted, count, remaining, reset }
`;
