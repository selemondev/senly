<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Telemetry</h1>

<p align="center">
  Find out whether the CLI sends usage reports.
</p>

<p align="center">
  <a href="https://senly.dev/docs/telemetry">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/telemetry">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Telemetry tells the CLI whether to send anonymous usage reports and which setting determined the result.

## Features

- **[Reporting status](https://senly.dev/docs/telemetry)** · Read the active setting and the reason for it.
- **[Opt out](https://senly.dev/docs/cli/environment-variables)** · Set `SENLY_TELEMETRY=0` to turn off reporting.
- **[Offline preview](https://senly.dev/docs/telemetry)** · Inspect settings without sending a network request.

## Getting Started

This package is private to the Senly workspace. It has no separate install.

Call `resolveTelemetryConfig` with `enabled` set to `false` to inspect the active status and disable reason without making network requests.

`telemetry-config.ts`

```ts
import { resolveTelemetryConfig } from "@senly/telemetry";

const configuration = await resolveTelemetryConfig({ enabled: false });
console.log(configuration.enabled, configuration.reason);
```

The example prints `false` and `option-disabled` by default.

If both variables are set, `DO_NOT_TRACK=1` takes priority over `SENLY_TELEMETRY=0`. See the [telemetry guide](https://senly.dev/docs/telemetry).

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
