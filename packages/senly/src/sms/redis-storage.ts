import { storedSms, type SmsStorage, type StoredSms } from "@senly/sms";
import type { Queue } from "bullmq";

import { realClock } from "../context/clock";

const retentionMs = 30 * 24 * 60 * 60_000;
const recipient = storedSms.shape.recipientHash.unwrap();

const write = `
local message, index = KEYS[1], KEYS[2]
local expected, revision, payload, ttl = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
if expected == '' then
  if redis.call('EXISTS', message, index) ~= 0 then return 0 end
elseif redis.call('GET', index) ~= expected or redis.call('EXISTS', message) == 0 then
  return 0
end
local result = 1
if ARGV[5] then
  if redis.call('GET', message) ~= ARGV[5] then return 0 end
  if redis.call('EXISTS', KEYS[3]) == 1 then
    payload, ttl, result = ARGV[6], ARGV[7], 2
  end
end
redis.call('MSET', message, payload, index, revision)
if ttl ~= '0' then
  redis.call('PEXPIRE', message, ttl)
  redis.call('PEXPIRE', index, ttl)
end
return result
`;

const save = "senlySmsSave";
const dispatch = "senlySmsDispatch";
type Client = Awaited<Queue["backend"]["client"]>;
const configured = new WeakSet<Client>();

function lifetime(row: StoredSms) {
	switch (row.state.type) {
		case "claimed":
		case "sending":
		case "unknown":
			return "0";
	}
	let latest = row.retryAt ?? 0;
	for (const attempt of row.history)
		latest = Math.max(latest, attempt.retryAt ?? 0);
	return String(Math.max(retentionMs, latest - realClock.now().getTime()));
}

const revision = (row: StoredSms, version: number) =>
	`${row.keyHash}:${row.fingerprint}:${version}`;

function decode(payload: string | null, keyHash: string) {
	if (payload === null) return null;
	const record = storedSms.parse(JSON.parse(payload));
	if (record.keyHash !== keyHash)
		throw new Error("The SMS record has an invalid key.");
	return record;
}

export function redisSmsStorage(queue: Queue, namespace: string): SmsStorage {
	if (!namespace.trim())
		throw new TypeError("Use a nonempty SMS storage namespace.");
	const prefix = namespace + ":{sms}:";
	const message = (hash: string) => prefix + "message:" + hash;
	const index = (id: string) => prefix + "id:" + id;
	const suppression = (hash: string) =>
		prefix + "suppression:" + recipient.parse(hash);

	async function client() {
		const redis = await queue.getBackend().client;
		if (!configured.has(redis)) {
			redis.defineCommand(save, { numberOfKeys: 2, lua: write });
			redis.defineCommand(dispatch, { numberOfKeys: 3, lua: write });
			configured.add(redis);
		}
		return redis;
	}

	async function persist(record: StoredSms, expectedVersion?: number) {
		const next = storedSms.parse(record);
		if (expectedVersion === undefined) {
			if (next.version !== 0)
				throw new RangeError("An SMS record must start at version zero.");
		} else if (expectedVersion < 0 || next.version !== expectedVersion + 1)
			return false;
		const redis = await client();
		return (
			(await redis.runCommand(save, [
				message(next.keyHash),
				index(next.id),
				expectedVersion === undefined ? "" : revision(next, expectedVersion),
				revision(next, next.version),
				JSON.stringify(next),
				lifetime(next),
			])) === 1
		);
	}

	return {
		insert: (row) => persist(row),
		compareAndSet: (version, next) => persist(next, version),
		async findByKey(keyHash) {
			const redis = await client();
			return decode(
				await redis.get(message(storedSms.shape.keyHash.parse(keyHash))),
				keyHash,
			);
		},
		async read(id) {
			const redis = await client();
			const pointer = await redis.get(index(storedSms.shape.id.parse(id)));
			if (pointer === null) return null;
			const keyHash = storedSms.shape.keyHash.parse(pointer.split(":", 1)[0]);
			const row = decode(await redis.get(message(keyHash)), keyHash);
			return row?.id === id ? row : null;
		},
		async startDispatch(input, deadlineAt) {
			const claim = storedSms.parse(input);
			if (claim.state.type !== "claimed" || !claim.recipientHash) return null;
			const now = realClock.now().getTime();
			const next = { ...claim, version: claim.version + 1, updatedAt: now };
			const sending = storedSms.parse({
				...next,
				deadlineAt,
				state: { type: "sending" },
			});
			const rejected: StoredSms = {
				...next,
				completedAt: now,
				state: { type: "rejected", reason: "opted_out" },
			};
			const redis = await client();
			const status = await redis.runCommand(dispatch, [
				message(claim.keyHash),
				index(claim.id),
				suppression(claim.recipientHash),
				revision(claim, claim.version),
				revision(next, next.version),
				JSON.stringify(sending),
				lifetime(sending),
				JSON.stringify(claim),
				JSON.stringify(rejected),
				lifetime(rejected),
			]);
			if (status === 1) return sending;
			if (status === 2) return rejected;
			return null;
		},
		async isSuppressed(hash) {
			const redis = await client();
			return (await redis.get(suppression(hash))) !== null;
		},
		async setSuppressed(hash, suppressed) {
			const redis = await client();
			const key = suppression(hash);
			if (suppressed === true) await redis.set(key, "1");
			else if (suppressed === false) await redis.del(key);
			else throw new TypeError("Use a boolean SMS suppression setting.");
		},
		async prune() {
			return 0;
		},
	};
}
