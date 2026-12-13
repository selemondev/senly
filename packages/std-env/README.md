<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Environment</h1>

<p align="center">
  Private workspace package with environment variable, runtime detection, terminal, and logging helpers.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/configuration"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/std-env">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

This private workspace package is bundled into public Senly packages and is not published to npm.

## Read an environment variable

Read an optional environment variable across runtimes with `getEnvVar`.

```ts
import { getEnvVar } from "@senly/std-env";

const environment = getEnvVar("NODE_ENV");
console.log(environment);
```

The helper returns the variable value when present or `undefined` when missing. Enforce required configuration in the calling package. Share runtime and terminal detection across internal workspaces through these helpers, and never print secrets or credentials to logs or terminal output.

## Source files

- [`env.ts`](./src/env.ts)
- [`errors.ts`](./src/errors.ts)
- [`logger.ts`](./src/logger.ts)
- [`color-depth.ts`](./src/color-depth.ts)

## Documentation

- [Environments](https://beta.senly.dev/docs/concepts/environments)
- [CLI environment variables](https://beta.senly.dev/docs/cli/environment-variables)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/std-env/LICENSE). © 2026 Senly.
