import { getEnvVar } from "@senly/std-env";
import * as z from "zod";

import { activate, catalogVariableNames } from "../configuration/activation";
import type {
	CatalogEntry,
	EnvSnapshot,
	InstanceMode,
	LoadedPeerModule,
	ProvidersReport,
} from "../configuration/catalog";
import { configFields, type ProviderConfig } from "../configuration/fields";
import type { ProviderConnection } from "../provider";
import type { PaymentProviderAdapter } from "./contract";
import { networkAccess } from "./networks/settings";

const peerSchema = z.looseObject({ __loadedPeerModule: z.never().optional() });

type ReadEnv = ProviderConnection["readEnv"];
type Pins = Readonly<Record<string, string>>;

interface TransferConnection extends Pick<
	ProviderConnection,
	"mode" | "readEnv"
> {
	readonly now?: () => Date;
	readonly pins?: Pins;
	readonly watchOnly?: boolean;
}

export interface TransferProvider {
	readonly type: "transfer";
	readonly id: string;
	readonly name: string;
	readonly config: ProviderConfig;
	catalog(): CatalogEntry;
	inspect(
		readEnv?: ReadEnv,
		mode?: InstanceMode,
		pins?: Pins,
	): {
		readonly missing: readonly string[];
		readonly report: ProvidersReport;
	};
	connect(input: TransferConnection): Promise<PaymentProviderAdapter>;
	twin?(): Promise<PaymentProviderAdapter>;
}

interface AdapterInput extends Pick<
	TransferConnection,
	"now" | "pins" | "watchOnly"
> {
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly peer: (name: string) => LoadedPeerModule;
}

export function defineTransferProvider(
	catalog: CatalogEntry<undefined>,
	create: (input: AdapterInput) => PaymentProviderAdapter | null,
): TransferProvider {
	const { twin } = catalog;
	const secrets = new Set(
		catalog.variables
			.filter((variable) => variable.secret)
			.map((variable) => variable.name),
	);
	const config = configFields(
		Object.fromEntries(
			catalogVariableNames([catalog]).map((name) => [
				name,
				{ name, secret: secrets.has(name), optional: true },
			]),
		),
	);
	function snapshot(readEnv: ReadEnv = getEnvVar): EnvSnapshot {
		const env: Record<string, string> = Object.create(null);
		for (const { name } of Object.values(config)) {
			const value = readEnv(name);
			if (value !== undefined) env[name] = value;
		}
		return env;
	}
	function inspect(env: EnvSnapshot, mode?: InstanceMode, pins: Pins = {}) {
		const report = activate({
			catalog: [catalog],
			env,
			baseURL: null,
			storedMode: mode ?? null,
			pins,
			peers: {},
		});
		const networks = report.providers.flatMap((provider) => provider.networks);
		const touched = networks.filter((network) => network.state !== "unset");
		const missing = (touched.length ? touched : networks).flatMap((network) =>
			network.reasons.flatMap((reason) =>
				reason.type === "missing_variable" ? [reason.variable] : [],
			),
		);
		return { missing, report };
	}
	return Object.freeze({
		type: "transfer" as const,
		id: catalog.key,
		name: catalog.name,
		config,
		catalog: () => catalog,
		...(twin && { twin: () => twin(undefined) }),
		inspect(readEnv?: ReadEnv, mode?: InstanceMode, pins?: Pins) {
			return inspect(snapshot(readEnv), mode, pins);
		},
		async connect({ mode, readEnv, pins, now, watchOnly }: TransferConnection) {
			const env = snapshot(readEnv);
			const { report } = inspect(env, mode, pins);
			if (
				!report.providers.some((provider) =>
					provider.networks.some(
						(network) =>
							networkAccess(network) === (watchOnly ? "watch_only" : "active"),
					),
				)
			) {
				const issue = report.providers
					.flatMap((entry) => entry.networks)
					.flatMap((network) => network.reasons)
					.find((reason) => reason.type === "invalid_variable");
				throw new TypeError(
					`No active ${catalog.name} payment networks in ${mode} mode.` +
						(issue ? " " + issue.fix : ""),
				);
			}
			const peers = new Map<string, LoadedPeerModule>();
			for (const dependency of catalog.peers) {
				const module = peerSchema.safeParse(await dependency.load());
				if (!module.success)
					throw new TypeError(`Invalid ${dependency.name} package.`);
				peers.set(dependency.name, module.data);
			}
			const adapter = create({
				env,
				report,
				now,
				pins,
				watchOnly,
				peer(name) {
					const module = peers.get(name);
					if (!module) throw new TypeError(`Missing ${name} package.`);
					return module;
				},
			});
			if (!adapter) throw new TypeError(`Unable to connect ${catalog.name}.`);
			return adapter;
		},
	});
}
