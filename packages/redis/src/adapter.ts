export type RedisArgument = string | Uint8Array;

export type RedisCommand = readonly [
	name: string,
	...arguments_: RedisArgument[],
];

/**
 * Client-neutral command boundary for Redis-backed Senly features.
 *
 * Adapters preserve command order and binary arguments. The application owns
 * the underlying client's connection lifecycle. Client and Redis failures
 * reject the returned promise.
 */
export interface RedisAdapter {
	sendCommand<TResult = unknown>(command: RedisCommand): Promise<TResult>;
}
