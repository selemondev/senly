<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Telemetry</h1>

<p align="center">
  Private workspace package resolving anonymous usage reporting configuration from options and environment variables.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/telemetry"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/telemetry">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

This private workspace package is bundled into public Senly packages that report CLI usage and is not published to npm.

## Inspect resolved configuration

Resolve a disabled configuration with `resolveTelemetryConfig` to inspect the active status and disable reason.

```ts
import { resolveTelemetryConfig } from "@senly/telemetry";

const settings = await resolveTelemetryConfig({ enabled: false });
console.log(settings.enabled, settings.reason);
```

The call returns the status and reason without network requests. Inspect the `reason` field when testing opt-out paths. `DO_NOT_TRACK=1` overrides all other flags, and `SENLY_TELEMETRY=0` also disables reporting.

## Source files

- [`config.ts`](./src/config.ts)
- [`client.ts`](./src/client.ts)
- [`schema.ts`](./src/schema.ts)
- [`store.ts`](./src/store.ts)

## Documentation

- [Telemetry settings](https://beta.senly.dev/docs/telemetry)
- [CLI environment variables](https://beta.senly.dev/docs/cli/environment-variables)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/telemetry/LICENSE). © 2026 Senly.
