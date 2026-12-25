<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Environment</h1>

<p align="center">
  Read environment settings in Senly packages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/configuration">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/std-env">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Environment helps Senly packages read settings and distinguish development, test, and production environments.

## Features

- **[Environment variables](https://senly.dev/docs/cli/environment-variables)** · Read a setting by name and detect when it is missing.
- **[Environment mode](https://senly.dev/docs/concepts/environments)** · Tell whether the app is in development, test, or production.
- **[Boolean settings](https://senly.dev/docs/cli/environment-variables)** · Read a flag as a true or false value.

## Getting Started

This package is private to the Senly workspace. It has no separate install.

Read an optional environment variable across runtimes with `getEnvVar`.

`read-env.ts`

```ts
import { getEnvVar } from "@senly/std-env";

const environment = getEnvVar("NODE_ENV");
console.log(environment);
```

The example prints the value of `NODE_ENV` when set, or `undefined` when the variable is absent. Enforce required environment variables in the calling package, and never print secrets or credentials to logs or terminal output.

See the [CLI environment variables](https://senly.dev/docs/cli/environment-variables) for supported settings.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
