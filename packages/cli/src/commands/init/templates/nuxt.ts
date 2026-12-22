import { posix } from "node:path";

import { nuxtModule } from "./nuxt-module";
import {
	HOSTED_PAGES,
	type HostedPage,
	clientImport,
	clientType,
	createClient,
	pageFile,
} from "./pages";
import { billingFile, mountFile, serverRouteDir } from "./shared";
import type { FrameworkTemplate, TemplateContext, TemplateFile } from "./types";

const hostedPage = (
	ctx: TemplateContext,
	appDir: string,
	hosted: HostedPage,
): TemplateFile =>
	pageFile(
		posix.join(appDir, `pages/${hosted.segment}/[token].vue`),
		`<script setup${ctx.ts ? ' lang="ts"' : ""}>
${clientImport(ctx, hosted, "@senly/vue")}
import "@senly/vue/styles.css";

const route = useRoute();
const client = shallowRef${ctx.ts ? `<${clientType(hosted)} | null>` : ""}(null);
${hosted.merchant ? `\nconst merchant = { name: ${JSON.stringify(ctx.appName)} };\n` : ""}
useHead({ meta: [{ name: "referrer", content: "no-referrer" }] });

onMounted(() => {
  client.value = ${createClient(hosted)}({
    apiURL: ${JSON.stringify(ctx.basePath)},
    token: String(route.params.token),
  });
});

onBeforeUnmount(() => client.value?.destroy());
</script>

<template>
  <main style="display: grid; justify-items: center; padding: 2rem 1rem">
    <${hosted.component} v-if="client" :client="client"${hosted.merchant ? ' :merchant="merchant"' : ""} />
  </main>
</template>
`,
		"@senly/vue",
		hosted,
	);

export const nuxt: FrameworkTemplate = (ctx) => {
	const appDir = ctx.srcDir ? "app" : "";
	const appPath = posix.join(appDir, "app.vue");
	const app: TemplateFile = {
		path: appPath,
		content: "<template>\n  <NuxtPage />\n</template>\n",
		role: "mount",
		dependencies: [],
		done: (before) => before.includes("<NuxtPage"),
		patch: (before) =>
			/<NuxtWelcome\s*\/>/.test(before)
				? before.replace(/<NuxtWelcome\s*\/>/, "<NuxtPage />")
				: null,
		manual: `Render <NuxtPage /> in ${appPath} so the checkout page at /checkout/<token> and the portal page at /portal/<token> show.`,
	};
	if (ctx.nuxtConfig) return nuxtModule(ctx, ctx.nuxtConfig, app);
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `server/utils/billing.${ext}`, "socket");
	const route = posix.join(serverRouteDir(ctx.basePath), `[...].${ext}`);
	return {
		files: [
			billing,
			mountFile(
				route,
				`import { billing } from "~~/${billing.path.replace(/\.[jt]s$/, "")}";

export default defineEventHandler((event) =>
  billing.handler(toWebRequest(event), {
    remoteAddress: getRequestIP(event),
  }),
);
`,
			),
			...HOSTED_PAGES.map((hosted) => hostedPage(ctx, appDir, hosted)),
			app,
		],
	};
};
