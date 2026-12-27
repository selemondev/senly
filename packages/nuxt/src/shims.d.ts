declare module "#senly/settings" {
	import type { SenlyDefinition } from "#senly/config";
	export const definition: SenlyDefinition;
	export const basePath: string;
	export const redisMount: string | undefined;
}
interface ImportMeta {
	readonly prerender?: boolean;
}
