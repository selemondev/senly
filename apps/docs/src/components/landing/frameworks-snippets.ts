import billingSource from "@snippets/frameworks/billing.ts?raw";
import honoServerSource from "@snippets/frameworks/index.ts?raw";

export interface SnippetFile {
	name: string;
	code: string;
}

const tidy = (code: string) => code.replaceAll("\t", "  ").trimEnd();

const BILLING = tidy(billingSource);

/** The checkout call every framework makes, indented to sit inside its handler. */
function createSession(indent: string, customerId: string, priceId: string) {
	return [
		"const session = await billing.checkout.sessions.create({",
		'  mode: "SUBSCRIPTION",',
		`  customer_id: ${customerId},`,
		`  line_items: [{ price_id: ${priceId}, quantity: 1 }],`,
		'  success_url: "/welcome",',
		'  cancel_url: "/pricing",',
		"});",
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
		{ name: "lib/billing.ts", code: BILLING },
		{
			name: "app/actions.ts",
			code: `"use server";

import { billing } from "@/lib/billing";

export async function checkout(customerId: string, priceId: string) {
${createSession("  ", "customerId", "priceId")}
  return session.url;
}`,
		},
	],
	nuxt: [
		{
			name: "server/api/billing/[...].ts",
			code: `import { billing } from "~~/server/utils/billing";

export default defineEventHandler((event) =>
  billing.handler(toWebRequest(event)),
);`,
		},
		{ name: "server/utils/billing.ts", code: BILLING },
		{
			name: "server/api/checkout.post.ts",
			code: `import { billing } from "~~/server/utils/billing";

export default defineEventHandler(async (event) => {
  const { customerId, priceId } = await readBody(event);
${createSession("  ", "customerId", "priceId")}
  return { url: session.url };
});`,
		},
	],
	sveltekit: [
		{
			name: "src/routes/api/billing/[...path]/+server.ts",
			code: `import { billing } from "$lib/server/billing";
import type { RequestHandler } from "./$types";

export const fallback: RequestHandler = ({ request }) =>
  billing.handler(request);`,
		},
		{ name: "src/lib/server/billing.ts", code: BILLING },
		{
			name: "src/routes/api/checkout/+server.ts",
			code: `import { json } from "@sveltejs/kit";
import { billing } from "$lib/server/billing";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request }) => {
  const { customerId, priceId } = await request.json();
${createSession("  ", "customerId", "priceId")}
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

export const ALL: APIRoute = ({ request }) => billing.handler(request);`,
		},
		{ name: "src/lib/billing.ts", code: BILLING },
		{
			name: "src/pages/api/checkout.ts",
			code: `import type { APIRoute } from "astro";
import { billing } from "../../lib/billing";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const { customerId, priceId } = await request.json();
${createSession("  ", "customerId", "priceId")}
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
		{ name: "app/lib/billing.server.ts", code: BILLING },
		{
			name: "app/routes/checkout.ts",
			code: `import { billing } from "~/lib/billing.server";
import type { Route } from "./+types/checkout";

export async function action({ request }: Route.ActionArgs) {
  const { customerId, priceId } = await request.json();
${createSession("  ", "customerId", "priceId")}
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
		{ name: "app/lib/billing.server.ts", code: BILLING },
		{
			name: "app/routes/checkout.ts",
			code: `import { json, type ActionFunctionArgs } from "@remix-run/node";
import { billing } from "~/lib/billing.server";

export async function action({ request }: ActionFunctionArgs) {
  const { customerId, priceId } = await request.json();
${createSession("  ", "customerId", "priceId")}
  return json({ url: session.url });
}`,
		},
	],
	solidstart: [
		{
			name: "src/routes/api/billing/[...all].ts",
			code: `import type { APIEvent } from "@solidjs/start/server";
import { billing } from "~/lib/billing";

const handler = ({ request }: APIEvent) => billing.handler(request);

export { handler as GET, handler as POST, handler as PUT };
export { handler as PATCH, handler as DELETE };`,
		},
		{ name: "src/lib/billing.ts", code: BILLING },
		{
			name: "src/lib/checkout.ts",
			code: `import { action } from "@solidjs/router";
import { billing } from "./billing";

export const checkout = action(async (customerId: string, priceId: string) => {
  "use server";
${createSession("  ", "customerId", "priceId")}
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
		{ name: "src/lib/billing.ts", code: BILLING },
		{
			name: "src/lib/checkout.ts",
			code: `import { createServerFn } from "@tanstack/react-start";
import { billing } from "./billing";

export const checkout = createServerFn({ method: "POST" })
  .validator((data: { customerId: string; priceId: string }) => data)
  .handler(async ({ data }) => {
${createSession("    ", "data.customerId", "data.priceId")}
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
		{ name: "src/lib/billing.ts", code: BILLING },
		{
			name: "src/pages/_api/checkout.ts",
			code: `import { billing } from "../../lib/billing";

export const POST = async (request: Request) => {
  const { customerId, priceId } = await request.json();
${createSession("  ", "customerId", "priceId")}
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

// Keep the billing route above express.json().
app.all("/api/billing/*splat", getRequestListener(billing.handler));
app.use(express.json());

app.post("/checkout", async (req, res) => {
${createSession("  ", "req.body.customerId", "req.body.priceId")}
  res.json({ url: session.url });
});

app.listen(3000);`,
		},
		{ name: "src/billing.ts", code: BILLING },
	],
	hono: [
		{ name: "src/index.ts", code: tidy(honoServerSource) },
		{ name: "src/billing.ts", code: BILLING },
	],
	elysia: [
		{
			name: "src/index.ts",
			code: `import { Elysia, t } from "elysia";
import { billing } from "./billing";

new Elysia()
  .all("/api/billing/*", ({ request }) => billing.handler(request))
  .post(
    "/checkout",
    async ({ body }) => {
${createSession("      ", "body.customerId", "body.priceId")}
      return { url: session.url };
    },
    { body: t.Object({ customerId: t.String(), priceId: t.String() }) },
  )
  .listen(3000);`,
		},
		{ name: "src/billing.ts", code: BILLING },
	],
	nitro: [
		{
			name: "server/api/billing/[...].ts",
			code: `import { defineHandler } from "nitro";
import { billing } from "../../utils/billing";

export default defineHandler((event) => billing.handler(event.req));`,
		},
		{ name: "server/utils/billing.ts", code: BILLING },
		{
			name: "server/api/checkout.post.ts",
			code: `import { defineHandler } from "nitro";
import { billing } from "../utils/billing";

export default defineHandler(async (event) => {
  const { customerId, priceId } = await event.req.json();
${createSession("  ", "customerId", "priceId")}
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

async function app(request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/billing/")) return billing.handler(request);
  if (pathname === "/checkout" && request.method === "POST") {
    const { customerId, priceId } = await request.json();
${createSession("    ", "customerId", "priceId")}
    return Response.json({ url: session.url });
  }
  return new Response("Not found", { status: 404 });
}

createServer(getRequestListener(app)).listen(3000);`,
		},
		{ name: "src/billing.ts", code: BILLING },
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
        const { customerId, priceId } = await request.json();
${createSession("        ", "customerId", "priceId")}
        return Response.json({ url: session.url });
      },
    },
  },
});`,
		},
		{ name: "src/billing.ts", code: BILLING },
	],
	deno: [
		{
			name: "src/index.ts",
			code: `import { billing } from "./billing.ts";

Deno.serve(async (request) => {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/billing/")) return billing.handler(request);
  if (pathname === "/checkout" && request.method === "POST") {
    const { customerId, priceId } = await request.json();
${createSession("    ", "customerId", "priceId")}
    return Response.json({ url: session.url });
  }
  return new Response("Not found", { status: 404 });
});`,
		},
		{ name: "src/billing.ts", code: BILLING },
	],
} satisfies Record<string, SnippetFile[]>;
