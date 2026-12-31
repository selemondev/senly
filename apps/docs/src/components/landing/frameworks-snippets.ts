import billingSource from "@snippets/frameworks/billing.ts?raw";
import honoServerSource from "@snippets/frameworks/index.ts?raw";

export interface SnippetFile {
	name: string;
	code: string;
}

const tidy = (code: string) => code.replaceAll("\t", "  ").trimEnd();

const HEADER_BILLING = tidy(billingSource);
const SOCKET_BILLING = HEADER_BILLING.replace(
	'trustedIpHeaders: ["x-forwarded-for"],',
	"trustSocketAddress: true,",
);

function createSession(
	indent: string,
	customerId: string,
	priceId: string,
	attemptId: string,
	includeCheckout = false,
) {
	return [
		"const session = await billing.checkout.sessions.create(",
		"  {",
		'    mode: "SUBSCRIPTION",',
		`    customer_id: ${customerId},`,
		`    line_items: [{ price_id: ${priceId}, quantity: 1 }],`,
		'    success_url: "/welcome",',
		'    cancel_url: "/pricing",',
		...(includeCheckout ? ["    checkout: { base_url: baseURL },"] : []),
		"  },",
		`  { idempotencyKey: \`checkout-\${${customerId}}-\${${priceId}}-\${${attemptId}}\` },`,
		");",
	]
		.map((line) => indent + line)
		.join("\n");
}

export const FRAMEWORK_FILES = {
	nextjs: [
		{
			name: "app/api/billing/[...all]/route.ts",
			code: `import { billing } from "@/lib/billing";

export const GET = billing.handler;
export const POST = billing.handler;
export const PUT = billing.handler;
export const PATCH = billing.handler;
export const DELETE = billing.handler;`,
		},
		{ name: "lib/billing.ts", code: HEADER_BILLING },
		{
			name: "app/actions.ts",
			code: `"use server";

import { billing } from "@/lib/billing";

export async function checkout(customerId: string, priceId: string, attemptId: string) {
${createSession("  ", "customerId", "priceId", "attemptId")}
  return session.url;
}`,
		},
	],
	nuxt: [
		{
			name: "nuxt.config.ts",
			code: `export default defineNuxtConfig({
  modules: ["@senlys/nuxt"],
  senly: {
    appName: "Acme",
  },
});`,
		},
		{
			name: "billing.ts",
			code: `import { defineSenlyConfig } from "@senlys/nuxt/config";

export default defineSenlyConfig({
  version: "2026-12-27",
  appName: "Acme",
  basePath: "/api/billing",
  database: "postgres",
  trustSocketAddress: true,
  testClocks: process.env.NODE_ENV === "development",
});`,
		},
		{
			name: "server/api/checkout.post.ts",
			code: `import { defineHandler, readBody } from "nuxt/server";

type CheckoutBody = { customerId: string; priceId: string; attemptId: string };

export default defineHandler(async (event) => {
  // The app must authorize the customer and price first.
  const { customerId, priceId, attemptId } =
    await readBody<CheckoutBody>(event);
  const baseURL = process.env.SENLY_URL;
  if (!baseURL) {
    throw new Error("SENLY_URL is required");
  }
  const billing = useSenly();
${createSession("  ", "customerId", "priceId", "attemptId", true)}
  return { url: session.url };
});`,
		},
	],
	sveltekit: [
		{
			name: "src/routes/api/billing/[...path]/+server.ts",
			code: `import { billing } from "$lib/server/billing";
import type { RequestHandler } from "./$types";

export const fallback: RequestHandler = ({
  request,
  getClientAddress,
}) => billing.handler(request, { remoteAddress: getClientAddress() });`,
		},
		{ name: "src/lib/server/billing.ts", code: SOCKET_BILLING },
		{
			name: "src/routes/api/checkout/+server.ts",
			code: `import { json } from "@sveltejs/kit";
import { billing } from "$lib/server/billing";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request }) => {
  const { customerId, priceId, attemptId } = await request.json();
${createSession("  ", "customerId", "priceId", "attemptId")}
  return json({ url: session.url });
};`,
		},
	],
	astro: [
		{
			name: "src/pages/api/billing/[...all].ts",
			code: `import type { APIRoute } from "astro";
import { billing } from "../../../lib/billing";

export const prerender = false;

export const ALL: APIRoute = ({ request, clientAddress }) =>
  billing.handler(request, { remoteAddress: clientAddress });`,
		},
		{ name: "src/lib/billing.ts", code: SOCKET_BILLING },
		{
			name: "src/pages/api/checkout.ts",
			code: `import type { APIRoute } from "astro";
import { billing } from "../../lib/billing";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const { customerId, priceId, attemptId } = await request.json();
${createSession("  ", "customerId", "priceId", "attemptId")}
  return Response.json({ url: session.url });
};`,
		},
	],
	"react-router": [
		{
			name: "app/routes/api.billing.$.ts",
			code: `import { billing } from "~/lib/billing.server";
import type { Route } from "./+types/api.billing.$";

export const loader = ({ request }: Route.LoaderArgs) =>
  billing.handler(request);
export const action = ({ request }: Route.ActionArgs) =>
  billing.handler(request);`,
		},
		{ name: "app/lib/billing.server.ts", code: HEADER_BILLING },
		{
			name: "app/routes/checkout.ts",
			code: `import { billing } from "~/lib/billing.server";
import type { Route } from "./+types/checkout";

export async function action({ request }: Route.ActionArgs) {
  const { customerId, priceId, attemptId } = await request.json();
${createSession("  ", "customerId", "priceId", "attemptId")}
  return { url: session.url };
}`,
		},
	],
	remix: [
		{
			name: "app/routes/api.billing.$.ts",
			code: `import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { billing } from "~/lib/billing.server";

export const loader = ({ request }: LoaderFunctionArgs) =>
  billing.handler(request);
export const action = ({ request }: ActionFunctionArgs) =>
  billing.handler(request);`,
		},
		{ name: "app/lib/billing.server.ts", code: HEADER_BILLING },
		{
			name: "app/routes/checkout.ts",
			code: `import { json, type ActionFunctionArgs } from "@remix-run/node";
import { billing } from "~/lib/billing.server";

export async function action({ request }: ActionFunctionArgs) {
  const { customerId, priceId, attemptId } = await request.json();
${createSession("  ", "customerId", "priceId", "attemptId")}
  return json({ url: session.url });
}`,
		},
	],
	solidstart: [
		{
			name: "src/routes/api/billing/[...all].ts",
			code: `import type { APIEvent } from "@solidjs/start/server";
import { billing } from "~/lib/billing";

const handler = ({ request, clientAddress }: APIEvent) =>
  billing.handler(request, { remoteAddress: clientAddress });

export { handler as GET, handler as POST, handler as PUT };
export { handler as PATCH, handler as DELETE };`,
		},
		{ name: "src/lib/billing.ts", code: SOCKET_BILLING },
		{
			name: "src/lib/checkout.ts",
			code: `import { action } from "@solidjs/router";
import { billing } from "./billing";

export const checkout = action(async (customerId: string, priceId: string, attemptId: string) => {
  "use server";
${createSession("  ", "customerId", "priceId", "attemptId")}
  return session.url;
});`,
		},
	],
	"tanstack-start": [
		{
			name: "src/routes/api/billing/$.ts",
			code: `import { createFileRoute } from "@tanstack/react-router";
import { billing } from "../../../lib/billing";

const handler = ({ request }: { request: Request }) => billing.handler(request);
const handlers = {
  GET: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler,
};

export const Route = createFileRoute("/api/billing/$")({ server: { handlers } });`,
		},
		{ name: "src/lib/billing.ts", code: HEADER_BILLING },
		{
			name: "src/lib/checkout.ts",
			code: `import { createServerFn } from "@tanstack/react-start";
import { billing } from "./billing";

export const checkout = createServerFn({ method: "POST" })
  .validator((data: { customerId: string; priceId: string; attemptId: string }) => data)
  .handler(async ({ data }) => {
${createSession("    ", "data.customerId", "data.priceId", "data.attemptId")}
    return { url: session.url };
  });`,
		},
	],
	waku: [
		{
			name: "src/pages/_api/api/billing/[...all].ts",
			code: `import { billing } from "../../../../lib/billing";

export const GET = billing.handler;
export const POST = billing.handler;
export const PUT = billing.handler;
export const PATCH = billing.handler;
export const DELETE = billing.handler;`,
		},
		{ name: "src/lib/billing.ts", code: HEADER_BILLING },
		{
			name: "src/pages/_api/checkout.ts",
			code: `import { billing } from "../../lib/billing";

export const POST = async (request: Request) => {
  const { customerId, priceId, attemptId } = await request.json();
${createSession("  ", "customerId", "priceId", "attemptId")}
  return Response.json({ url: session.url });
};`,
		},
	],
	express: [
		{
			name: "src/index.ts",
			code: `import { getRequestListener } from "@hono/node-server";
import express from "express";
import { billing } from "./billing";

const app = express();

app.all("/api/billing/*splat", getRequestListener(billing.handler));
app.use(express.json());

app.post("/checkout", async (req, res) => {
${createSession("  ", "req.body.customerId", "req.body.priceId", "req.body.attemptId")}
  res.json({ url: session.url });
});

app.listen(3000);`,
		},
		{ name: "src/billing.ts", code: SOCKET_BILLING },
	],
	hono: [
		{ name: "src/index.ts", code: tidy(honoServerSource) },
		{ name: "src/billing.ts", code: SOCKET_BILLING },
	],
	elysia: [
		{
			name: "src/index.ts",
			code: `import { Elysia, t } from "elysia";
import { billing } from "./billing";

new Elysia()
  .all("/api/billing/*", ({ request, server }) => billing.handler(request, server))
  .post(
    "/checkout",
    async ({ body }) => {
${createSession("      ", "body.customerId", "body.priceId", "body.attemptId")}
      return { url: session.url };
    },
    { body: t.Object({ customerId: t.String(), priceId: t.String(), attemptId: t.String() }) },
  )
  .listen(3000);`,
		},
		{ name: "src/billing.ts", code: SOCKET_BILLING },
	],
	nitro: [
		{
			name: "server/api/billing/[...].ts",
			code: `import { defineHandler } from "nitro";
import { billing } from "../../utils/billing";

export default defineHandler((event) =>
  billing.handler(event.req, { remoteAddress: event.req.ip }),
);`,
		},
		{ name: "server/utils/billing.ts", code: SOCKET_BILLING },
		{
			name: "server/api/checkout.post.ts",
			code: `import { defineHandler } from "nitro";
import { billing } from "../utils/billing";

export default defineHandler(async (event) => {
  const { customerId, priceId, attemptId } = await event.req.json();
${createSession("  ", "customerId", "priceId", "attemptId")}
  return Response.json({ url: session.url });
});`,
		},
	],
	nodejs: [
		{
			name: "src/index.ts",
			code: `import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { billing } from "./billing";

async function app(request: Request, env: unknown) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/billing/")) return billing.handler(request, env);
  if (pathname === "/checkout" && request.method === "POST") {
    const { customerId, priceId, attemptId } = await request.json();
${createSession("    ", "customerId", "priceId", "attemptId")}
    return Response.json({ url: session.url });
  }
  return new Response("Not found", { status: 404 });
}

createServer(getRequestListener(app)).listen(3000);`,
		},
		{ name: "src/billing.ts", code: SOCKET_BILLING },
	],
	bun: [
		{
			name: "src/index.ts",
			code: `import { billing } from "./billing";

Bun.serve({
  routes: {
    "/api/billing/*": billing.handler,
    "/checkout": {
      POST: async (request) => {
        const { customerId, priceId, attemptId } = await request.json();
${createSession("        ", "customerId", "priceId", "attemptId")}
        return Response.json({ url: session.url });
      },
    },
  },
});`,
		},
		{ name: "src/billing.ts", code: SOCKET_BILLING },
	],
} satisfies Record<string, SnippetFile[]>;
