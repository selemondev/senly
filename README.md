<div align="center">
  <h1>Senly</h1>
  <p><strong>Billing infrastructure for mobile money.</strong></p>
</div>

Senly is a billing framework for TypeScript applications that charge over mobile money. It provides a comprehensive set of features out of the box and includes a plugin ecosystem that simplifies adding advanced functionality with minimal code in a short amount of time. Whether you need one-time payments, subscriptions, usage-based pricing, seats, or entitlements that unlock the moment a payment is made, it lets you focus on building your product instead of reinventing billing.

## Why Senly

Billing on mobile money has no standard. Every integration drifts. Two teams solve the same problem in two different ways, and both ship security holes that were unaccounted for. Nothing arrives with batteries included.

I built Senly out of frustration. I kept seeing the same question, asked again and again: how do you integrate billing on mobile money? The answers are blog posts and articles. Some are wrong. Some are out of date. Almost none of them show the whole solution, so you find the missing pieces yourself.

Senly is my answer to that question. 

## Comparison

Senly is not the only way to bill over mobile money. Here is how it compares to
the alternatives you would otherwise reach for.

**vs Other Billing Libraries**

- Complete billing built in - Subscriptions, invoices, refunds, seats and entitlements, not just a payment call
- Works with your stack - Mount it in any TypeScript app, whatever framework you already use
- Extend it with plugins - Add what you need without forking Senly or working around it
- No lost or duplicate payments - Payments that arrive late, twice, or never are handled for you
- Component library included - Prebuilt components for checkout screens and payment flows, ready to use and restyle
- Test the whole flow locally - Test payments reach the app on your machine, so you see how checkout behaves before you launch
- Fully typed - Your editor knows every field, so mistakes show up before you ship

**vs Managed Billing Services**

- Your customers stay yours - Customers, invoices and payments live in your database
- No cut of your revenue - Senly never touches the money, so it takes nothing per transaction
- One place to look - Billing sits beside the rest of your product data, in the same queries
- Runs where you host - Your servers, your region, your rules
- Build your own screens - No dashboard you are stuck with

**vs Rolling Your Own**

- The hard parts are solved - Late payments, repeated callbacks and refunds are already worked out
- Billing stops being your problem - It is no longer a system your team owns and maintains
- Custom rules without a fork - Write a plugin instead of rewriting the engine
- Ready for real traffic - Retries, webhooks, background jobs and audit trails are included

## Security

If you find a security vulnerability in Senly, do not open a public issue. Report it through
[GitHub Security Advisories](https://github.com/selemondev/senly/security/advisories/new).
