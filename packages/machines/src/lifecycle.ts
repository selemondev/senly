import { ApiError } from "@senly/errors";
import { type AnyStateMachine, transition as nextSnapshot } from "xstate";

/** A refusal for one `EVENT:STATUS` pair, returned instead of the generic `INVALID_STATUS_TRANSITION`. */
export interface IllegalTransition {
	message: string;
	code: string;
	status: 400 | 409;
}

/** The refusal for any move the error map does not name. */
export const UNMAPPED_REFUSAL = {
	code: "INVALID_STATUS_TRANSITION",
	httpStatus: 409,
} as const;

/** One `EVENT:STATUS` pair the lifecycle refuses with a specific code, as plain data. */
export interface LifecycleRefusal<
	TStatus extends string,
	TEventType extends string,
> {
	event: TEventType;
	status: TStatus;
	code: string;
	httpStatus: 400 | 409;
	message: string;
}

export interface LifecycleEdge<
	TStatus extends string,
	TEventType extends string,
> {
	event: TEventType;
	target: TStatus;
	guard: string | null;
	/** The transition's `description`: what happens for the move to take place, in plain words. */
	description: string | null;
}

export interface LifecycleState<
	TStatus extends string,
	TEventType extends string,
> {
	status: TStatus;
	final: boolean;
	on: LifecycleEdge<TStatus, TEventType>[];
}

/** A JSON-serializable view of a lifecycle, for docs, Studio and agents. */
export interface LifecycleGraph<
	TStatus extends string,
	TEventType extends string,
> {
	id: string;
	initial: TStatus;
	/** Every status a new row can be written in; `initial` unless the lifecycle lists more. */
	createdIn: TStatus[];
	states: LifecycleState<TStatus, TEventType>[];
}

export interface Lifecycle<
	TStatus extends string,
	TEvent extends { type: string },
> {
	readonly machine: AnyStateMachine;
	/** The resource noun, such as "payment intent". */
	readonly name: string;
	readonly statuses: readonly TStatus[];
	/** Returns the status `event` moves `current` to, or throws an `ApiError` when the move is not allowed. */
	transition(current: TStatus, event: TEvent): TStatus;
	can(current: TStatus, event: TEvent): boolean;
	/** Lists the statuses `event` is allowed from, in machine order, for `WHERE status IN (…)` guards. */
	sources(event: TEvent): TStatus[];
	graph(): LifecycleGraph<TStatus, TEvent["type"]>;
	/** Lists the moves refused with a specific code instead of `INVALID_STATUS_TRANSITION`, in error map order. */
	refusals(): readonly LifecycleRefusal<TStatus, TEvent["type"]>[];
}

type GuardConfig = string | { type: string } | ((...args: never[]) => boolean);

interface TransitionObject {
	target?: string | string[];
	guard?: GuardConfig;
	description?: string;
}

type TransitionConfig =
	| string
	| TransitionObject
	| Array<string | TransitionObject>;

interface StateConfig {
	type?: string;
	on?: Record<string, TransitionConfig>;
}

const isString = (
	value: string | TransitionObject | GuardConfig | undefined,
): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const edgesOf = (event: string, config: TransitionConfig) =>
	(Array.isArray(config) ? config : [config]).flatMap((entry) => {
		if (isString(entry)) {
			return [{ event, target: entry, guard: null, description: null }];
		}
		const targets = Array.isArray(entry.target)
			? entry.target
			: entry.target === undefined
				? []
				: [entry.target];
		return targets.map((target) => ({
			event,
			target,
			guard: isString(entry.guard) ? entry.guard : null,
			description: entry.description ?? null,
		}));
	});

export const defineLifecycle = <
	TStatus extends string,
	TEvent extends { type: string },
>(options: {
	machine: AnyStateMachine;
	/** Noun used in "Invalid refund status 'X'". */
	name: string;
	/** Noun phrase with article used in "Cannot 'PAY' an invoice in 'VOID' status". */
	subject: string;
	errors?: Partial<Record<`${TEvent["type"]}:${TStatus}`, IllegalTransition>>;
	/** Statuses a row is inserted in besides the machine's initial state. */
	alsoCreatedIn?: readonly TStatus[];
}): Lifecycle<TStatus, TEvent> => {
	const { machine, name, subject } = options;
	const errors: Partial<Record<string, IllegalTransition>> =
		options.errors ?? {};
	// SAFETY: every machine passed here keys its top-level states by TStatus values.
	const statuses = Object.keys(machine.states) as TStatus[];
	const refusals = Object.entries(errors).flatMap(([key, refusal]) => {
		if (!refusal) return [];
		const split = key.indexOf(":");
		return [
			{
				// SAFETY: error map keys are typed as `${TEvent["type"]}:${TStatus}`.
				event: key.slice(0, split) as TEvent["type"],
				// SAFETY: error map keys are typed as `${TEvent["type"]}:${TStatus}`.
				status: key.slice(split + 1) as TStatus,
				code: refusal.code,
				httpStatus: refusal.status,
				message: refusal.message,
			},
		];
	});

	const resolve = (current: TStatus) => {
		if (!Object.hasOwn(machine.states, current)) {
			throw new ApiError(
				`Invalid ${name} status '${current}'`,
				"INVALID_STATUS",
				400,
			);
		}
		return machine.resolveState({ value: current, context: {} });
	};

	const refuse = (current: TStatus, event: TEvent): ApiError => {
		const specific = errors[`${event.type}:${current}`];
		if (specific) {
			return specific.status === 409
				? new ApiError(specific.message, specific.code, 409, {
						status: current,
					})
				: new ApiError(specific.message, specific.code, 400);
		}
		return new ApiError(
			`Cannot '${event.type}' ${subject} in '${current}' status`,
			UNMAPPED_REFUSAL.code,
			UNMAPPED_REFUSAL.httpStatus,
			{ status: current },
		);
	};

	return {
		machine,
		name,
		statuses,
		transition(current, event) {
			const snapshot = resolve(current);
			if (!snapshot.can(event)) {
				throw refuse(current, event);
			}
			const [next] = nextSnapshot(machine, snapshot, event);
			// SAFETY: the machines are flat, so a snapshot value is one top-level state key, a TStatus.
			return next.value as TStatus;
		},
		can(current, event) {
			return resolve(current).can(event);
		},
		sources(event) {
			return statuses.filter((status) =>
				machine.resolveState({ value: status, context: {} }).can(event),
			);
		},
		graph() {
			// SAFETY: machine.config is the literal config the machine was created from; StateConfig only reads `type` and `on`.
			const states = machine.config.states as Record<string, StateConfig>;
			// SAFETY: the initial state of every lifecycle machine is a TStatus key.
			const initial = machine.config.initial as TStatus;
			return {
				id: machine.id,
				initial,
				createdIn: [initial, ...(options.alsoCreatedIn ?? [])],
				states: statuses.map((status) => {
					const config = states[status] ?? {};
					return {
						status,
						final: config.type === "final",
						// SAFETY: `on` keys are TEvent types and targets are TStatus keys, both checked by xstate's setup types.
						on: Object.entries(config.on ?? {}).flatMap(([event, target]) =>
							edgesOf(event, target),
						) as LifecycleEdge<TStatus, TEvent["type"]>[],
					};
				}),
			};
		},
		refusals() {
			return refusals;
		},
	};
};
