/**
 * Sliding-window log limit on KEYS[1]; ARGV is [now, windowMs, max, member] and only admitted requests are stored.
 * Returns [admitted (0|1), count, remaining, reset], where reset is the earliest epoch ms another request can pass.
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
