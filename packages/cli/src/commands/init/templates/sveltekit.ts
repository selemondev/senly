import { posix } from "node:path";

import { pageFile } from "./checkout";
import { billingFile, importPath, mountFile, routeDir } from "./shared";
import type { FrameworkTemplate } from "./types";

export const sveltekit: FrameworkTemplate = (ctx) => {
	const ext = ctx.ts ? "ts" : "js";
	const billing = billingFile(ctx, `src/lib/server/billing.${ext}`, "socket");
	const route = posix.join(
		"src/routes",
		routeDir(ctx.basePath),
		`[...path]/+server.${ext}`,
	);
	const kitMajor = Number(
		/\d+/.exec(ctx.dependencies["@sveltejs/kit"] ?? "")?.[0] ?? 3,
	);
	const from = billing.path.startsWith("src/lib/")
		? `${kitMajor < 3 ? "$lib" : "#lib"}/${billing.path.slice("src/lib/".length).replace(/\.[jt]s$/, "")}`
		: importPath(route, billing.path);
	const lazy =
		"// Loading billing on the first request lets `vite build` analyse this route without SENLY_SECRET, so a missing secret fails that request instead of the build.";
	const content = ctx.ts
		? `import type { RequestHandler } from "./$types";

${lazy}
export const fallback: RequestHandler = async ({
  request,
  getClientAddress,
}) => {
  const { billing } = await import("${from}");
  return billing.handler(request, { remoteAddress: getClientAddress() });
};
`
		: `${lazy}
export const fallback = async ({ request, getClientAddress }) => {
  const { billing } = await import("${from}");
  return billing.handler(request, { remoteAddress: getClientAddress() });
};
`;
	const checkout = pageFile(
		"src/routes/checkout/[token]/+page.svelte",
		`<script${ctx.ts ? ' lang="ts"' : ""}>
  import { page } from "$app/state";
  import { Checkout, ${ctx.ts ? "type CheckoutClient, " : ""}createCheckoutClient } from "@senly/svelte";
  import "@senly/svelte/styles.css";

  let client${ctx.ts ? ": CheckoutClient | null" : ""} = $state(null);

  $effect(() => {
    const next = createCheckoutClient({
      apiURL: ${JSON.stringify(ctx.basePath)},
      token: page.params.token ?? "",
    });
    client = next;
    return () => next.destroy();
  });
</script>

<svelte:head>
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<main style="display: grid; justify-items: center; padding: 2rem 1rem">
  {#if client}
    <Checkout {client} merchant={{ name: ${JSON.stringify(ctx.appName)} }} />
  {/if}
</main>
`,
		"@senly/svelte",
	);
	return { files: [billing, mountFile(route, content), checkout] };
};
