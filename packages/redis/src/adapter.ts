export type RedisArgument = string | Uint8Array;

export type RedisCommand = readonly [
	name: string,
	...arguments_: RedisArgument[],
];

/**
 * Executes raw Redis commands without coupling Senly to a client library.
 *
 * The caller owns the connection lifecycle. Implementations must preserve
 * argument order and binary values and reject command failures.
 */
export interface RedisAdapter {
	sendCommand<TResult = unknown>(command: RedisCommand): Promise<TResult>;
}
