export const HEARTBEAT_SET_SCRIPT = `
redis.call("hset", KEYS[1], ARGV[1], ARGV[2])
local ttl = tonumber(ARGV[3])
local current = redis.call("pttl", KEYS[1])
if current < ttl then
  redis.call("pexpire", KEYS[1], ttl)
end
return 1
`;

export const HEARTBEAT_DEL_SCRIPT = `
redis.call("hdel", KEYS[1], ARGV[1])
if redis.call("hlen", KEYS[1]) == 0 then
  redis.call("del", KEYS[1])
end
return 1
`;

export const HEARTBEAT_ACTIVE_SCRIPT = `
local now = tonumber(ARGV[1])
local entries = redis.call("hgetall", KEYS[1])
local active = 0
for i = 1, #entries, 2 do
  local field = entries[i]
  local exp = tonumber(entries[i + 1])
  if exp and exp > now then
    active = 1
  else
    redis.call("hdel", KEYS[1], field)
  end
end
return active
`;
