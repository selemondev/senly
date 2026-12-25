<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Telemetry</h1>

<p align="center">
  Resolve configuration for anonymous CLI usage reporting from caller inputs and environment variables.
</p>

<p align="center">
  <a href="https://senly.dev/docs/telemetry"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/telemetry">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The Telemetry package is private to the Senly workspace and has no standalone install.

## Inspect resolved configuration

Call `resolveTelemetryConfig` with `enabled` set to `false` to inspect the active status and disable reason without making network requests.

`telemetry-config.ts`

```ts
import { resolveTelemetryConfig } from "@senly/telemetry";

const configuration = await resolveTelemetryConfig({ enabled: false });
console.log(configuration.enabled, configuration.reason);
```

The example prints `false` and `option-disabled` by default. When `DO_NOT_TRACK=1` or `SENLY_TELEMETRY=0` is set, the environment variable overrides that reason as documented in the table.

## Opt-out controls

| Control                  | Effect                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `DO_NOT_TRACK=1`         | Overrides all other flags and disables reporting                                        |
| `SENLY_TELEMETRY=0`      | Disables reporting and takes priority over `enabled` set to `false`                     |
| `enabled` set to `false` | Disables reporting with reason `option-disabled` when no environment override is active |

## Source files

- [`config.ts`](./src/config.ts)
- [`client.ts`](./src/client.ts)
- [`schema.ts`](./src/schema.ts)
- [`store.ts`](./src/store.ts)

## Documentation

- [Telemetry settings](https://senly.dev/docs/telemetry)
- [CLI environment variables](https://senly.dev/docs/cli/environment-variables)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/telemetry/LICENSE). © 2026 Senly.
