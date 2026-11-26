export interface CircuitBreakerStats {
	readonly fires: number;
	readonly failures: number;
	readonly successes: number;
	readonly rejects: number;
	readonly timeouts: number;
}

export interface CircuitBreakerHandle {
	readonly name: string;
	readonly opened: boolean;
	readonly halfOpen: boolean;
	readonly closed: boolean;
	readonly isShutdown: boolean;
	readonly stats: CircuitBreakerStats;
	open(): void;
	close(): void;
	shutdown(): void;
	on(
		event: "open" | "halfOpen" | "close" | "success" | "failure",
		listener: () => void,
	): void;
}

export interface WebhookCircuitBreakerHandle extends CircuitBreakerHandle {
	fire<T>(fn: () => Promise<T>): Promise<T>;
}
