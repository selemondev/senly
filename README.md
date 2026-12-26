<h1 align="center">
  <a href="https://senly.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.png" />
      <img src=".github/assets/banner-dark.png" alt="Senly. Billing Infrastructure For The Modern Era." width="100%" />
    </picture>
  </a>
</h1>

<div align="center">

[![CI](https://github.com/selemondev/senly/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/selemondev/senly/actions/workflows/ci.yml?query=branch%3Adev)

<!-- automd:badges name="@senlys/core" github="selemondev/senly" license licenseBranch="dev" no-npmDownloads -->

[![npm version](https://img.shields.io/npm/v/@senlys/core)](https://npmjs.com/package/@senlys/core)
[![license](https://img.shields.io/github/license/selemondev/senly)](https://github.com/selemondev/senly/blob/dev/LICENSE)

<!-- /automd -->

</div>

<p align="center">
  <a href="https://senly.dev/docs">Documentation</a> ·
  <a href="https://senly.dev/ui">UI</a> ·
  <a href="https://senly.dev/schema">Schema</a> ·
  <a href="https://senly.dev/studio">Studio</a> ·
  <a href="https://senly.dev/cli">CLI</a>
</p>

Senly is an open-source, framework-agnostic billing framework for TypeScript. It provides the primitives, tooling, and extensible infrastructure to build billing systems directly into your applications. From subscriptions and usage-based billing to mobile money, stablecoins, and machine-to-machine payments, Senly lets you define how your billing infrastructure works.

Whether you're adding billing to an existing application, extending a commerce
framework, or building an entire billing platform, Senly provides the foundation.

## Why Senly?

Billing should be a programmable part of your application. If you're familiar with shadcn ui and how it gives developers the building blocks to create their own interfaces, think of Senly in a similar way, but for billing. The idea is to give developers the individual pieces that make up a billing system, think of them as Lego blocks that you could put together to monetize your SaaS, introduce billing into an existing application or even build an entire billing platform of your own.

Senly brings the underlying infrastructure together in a modular ecosystem
without prescribing the product or business model you build on top of it.

- **Programmable** - Define and extend billing behavior directly in your code.
- **Extensible** - Introduce new functionality through plugins, custom schemas,
  and integrations.
- **Framework-agnostic** - Integrate with your existing TypeScript stack.
- **Payment flexibility** - Support mobile money, stablecoins, and x402 payments
  using your own credentials.
- **Ownership** - Run on your own infrastructure, retain your billing data,
  and keep your revenue. Senly takes no share of your transactions.
- **Open source** - Build, modify, and distribute your own solutions under
  the MIT license.

## Contributing

Senly is free and open-source software. Contributions to the framework,
its ecosystem, and documentation are welcome.

- [Contributing Guide](CONTRIBUTING.md)
- [GitHub Discussions](https://github.com/selemondev/senly/discussions)
- [Report an Issue](https://github.com/selemondev/senly/issues)

[Code of Conduct](CODE_OF_CONDUCT.md) · [Security Policy](SECURITY.md)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
