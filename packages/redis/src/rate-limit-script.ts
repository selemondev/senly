import type { RateLimitConsumeResult } from "./index.js";

// ARGV: now, member, then windowMs and max for each key in KEYS order.
export const RATE_LIMIT_CONSUME_SCRIPT = `
local now = tonumber(ARGV[1])
local member = ARGV[2]
local counts = {}
local admitted = 1

for i = 1, #KEYS do
  local windowMs = tonumber(ARGV[i * 2 + 1])
  local max = tonumber(ARGV[i * 2 + 2])
  redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now - windowMs)
  counts[i] = redis.call('ZCARD', KEYS[i])
  if counts[i] >= max then
    admitted = 0
  end
end

local results = {}
for i = 1, #KEYS do
  local windowMs = tonumber(ARGV[i * 2 + 1])
  local max = tonumber(ARGV[i * 2 + 2])
  local count = counts[i]
  local hasRoom = 0
  if count < max then
    hasRoom = 1
  end
  if admitted == 1 then
    redis.call('ZADD', KEYS[i], now, member)
    count = count + 1
  end

  redis.call('PEXPIRE', KEYS[i], windowMs)

  local oldest = redis.call('ZRANGE', KEYS[i], 0, 0, 'WITHSCORES')
  local reset = now + windowMs
  if oldest[2] then
    reset = tonumber(oldest[2]) + windowMs
  end

  local remaining = max - count
  if remaining < 0 then
    remaining = 0
  end

  table.insert(results, hasRoom)
  table.insert(results, count)
  table.insert(results, remaining)
  table.insert(results, reset)
end

return results
`;

export const RATE_LIMIT_RELEASE_SCRIPT = `return redis.call('ZREM', KEYS[1], ARGV[1])`;

export const parseRateLimitScriptResults = (
	reply: readonly number[],
	member: string,
): RateLimitConsumeResult[] => {
	const results: RateLimitConsumeResult[] = [];
	for (let index = 0; index < reply.length; index += 4) {
		const [admitted, count = 0, remaining = 0, reset = 0] = reply.slice(
			index,
			index + 4,
		);
		results.push({ admitted: admitted === 1, count, remaining, reset });
	}
	return results.every((result) => result.admitted)
		? results.map((result) => ({ ...result, member }))
		: results;
};
