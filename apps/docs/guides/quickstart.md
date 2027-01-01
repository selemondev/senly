# Verify a Senly webhook locally

This example verifies a signed invoice event and rejects the same signature after one extra space changes the payload. You can run it locally without a billing server, database, Redis instance or provider account.

Get approval before installing the package or creating the file. Use Node.js 24 or later and the project’s package manager in an empty directory or an existing application.

| Manager | Install one published package                           |
| ------- | ------------------------------------------------------- |
| npm     | `npm install --save-exact @senlys/webhooks@{{version}}` |
| pnpm    | `pnpm add --save-exact @senlys/webhooks@{{version}}`    |
| Yarn    | `yarn add --exact @senlys/webhooks@{{version}}`         |
| Bun     | `bun add --exact @senlys/webhooks@{{version}}`          |

Save this file as `verify.mjs`. It uses a fresh signing key for this process only.

```js title="verify.mjs"
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { signPayload, verifyWebhookFromRequest } from "@senlys/webhooks";

const secret = "whsec_" + randomBytes(32).toString("base64");
const body = JSON.stringify({ id: "evt_local", type: "invoice.paid" });
const headers = await signPayload("whd_local", body, secret);

async function receive(payload) {
	const request = new Request("http://127.0.0.1/webhook", {
		method: "POST",
		headers,
		body: payload,
	});
	return verifyWebhookFromRequest(request, { secret });
}

const result = await receive(body);
assert.equal(result.ok, true);
assert.equal(result.event.id, "evt_local");
assert.equal((await receive(body + " ")).ok, false);
console.log("Verified");
```

Run **`node verify.mjs`** and look for `Verified` after both checks pass. For a real receiver, use the endpoint secret from the server environment, verify the original request before parsing and persist delivery IDs. See [webhook handling](https://senly.dev/docs/{{api}}/webhooks.md).

## Start a billing server

For full billing, use a separate local PostgreSQL database and Redis instance. Keep production credentials out of the environment. Set `SENLY_TELEMETRY=0` for the trial. Select a CLI and core distribution that support [API {{api}}](https://senly.dev/docs/{{api}}.md). Check the selected packages before using this path. Run the matching local CLI from the project. For a new app, use the parent workspace that contains the CLI.

| Manager | Preview a new Node.js app                                                        | Start the generated app |
| ------- | -------------------------------------------------------------------------------- | ----------------------- |
| npm     | `npm exec --offline -- senly init trial --framework node --no-migrate --dry-run` | `npm run dev`           |
| pnpm    | `pnpm exec senly init trial --framework node --no-migrate --dry-run`             | `pnpm dev`              |
| Yarn    | `yarn exec senly init trial --framework node --no-migrate --dry-run`             | `yarn dev`              |
| Bun     | `bun run senly init trial --framework node --no-migrate --dry-run`               | `bun run dev`           |

1. For an existing app, omit `trial --framework node` and run the preview at its root. Check the proposed dependencies, routes, environment files and coding agent settings. After explicit approval, repeat without `--dry-run` and keep `--no-migrate`. For a noninteractive run, add `--yes` only when the team approves the proposed defaults. Decline tunnels and leave provider credentials unset.
2. In the app directory, confirm that the installed core supports the date and `src/billing.ts` pins `{{api}}`. Set `DATABASE_URL` and `REDIS_URL` for the isolated services. Keep the generated local secret private.
3. Use the same CLI prefix from the table with `migrate --dry-run` in place of `init` and its arguments. After reviewing the SQL and obtaining approval, run `migrate`. See [migration options](https://senly.dev/docs/{{api}}/cli/migrate.md).
4. Start the app in an isolated development environment. For the [generated Node server](https://senly.dev/docs/{{api}}/frameworks/node.md), request `GET http://127.0.0.1:3000/api/billing/ready` and check for HTTP 200. For another framework, use its server address. Stop the server after the check. A successful response confirms that the billing server is ready. To test provider behavior, use the [sandbox](https://senly.dev/sandbox.md).
