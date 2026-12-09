# Azure Communication Services email for Strapi 5

[![npm](https://img.shields.io/npm/v/strapi-provider-email-azure-acs)](https://www.npmjs.com/package/strapi-provider-email-azure-acs)
[![CI](https://github.com/giri943/strapi-provider-email-azure-acs/actions/workflows/ci.yml/badge.svg)](https://github.com/giri943/strapi-provider-email-azure-acs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Sponsor](https://img.shields.io/github/sponsors/giri943?label=Sponsor&logo=GitHub)](https://github.com/sponsors/giri943)

Send your Strapi emails through Azure Communication Services. Password resets, account confirmations, two-factor codes and your own `send()` calls all go out through ACS, with nothing else to change in your code.

<p align="center">
  <a href="https://github.com/giri943/strapi-provider-email-azure-acs/blob/main/assets/video/demo.mp4">
    <img src="https://raw.githubusercontent.com/giri943/strapi-provider-email-azure-acs/main/assets/video/demo.webp" alt="Demo on Strapi 5.66 in four steps: add the provider in config/plugins.ts, Test connection in Settings > Email reports Connected, send a test email, and the email arrives with a verified signature and tracking off" width="800">
  </a>
  <br>
  <sub>Recorded against a local ACS stand-in, so no real email was sent. <a href="https://github.com/giri943/strapi-provider-email-azure-acs/blob/main/assets/video/demo.mp4">Watch the full video</a>.</sub>
</p>

## Why this one

- **Plugs into Strapi's own email plugin**, so everything that already sends email keeps working, including [`strapi-plugin-mfa`](https://www.npmjs.com/package/strapi-plugin-mfa).
- **Sign in however your team does**: a connection string, or Microsoft Entra ID (managed identity, workload identity, a service principal) with no keys to store.
- **Test connection** in *Settings > Email* tells you straight away whether the credentials work, without sending anything.
- **Safe by default**: header injection is refused, keys and recipient addresses never show up in error messages, and open and click tracking is off.
- Attachments and inline images, retries and timeouts, TypeScript types, and Microsoft's stable Azure SDK.

Needs Node.js 22+ and Strapi 5.

## Setup

**1. Install**

```bash
npm install strapi-provider-email-azure-acs
# or
yarn add strapi-provider-email-azure-acs
```

**2. Add your ACS details to `.env`**

In the Azure portal, copy a connection string from your Communication Services resource (**Settings > Keys**). The sender must be an address on a domain connected to that resource.

```bash
ACS_CONNECTION_STRING=endpoint=https://<resource>.communication.azure.com/;accesskey=<key>
EMAIL_FROM=DoNotReply@yourdomain.com
```

**3. Point Strapi at it in `config/plugins.ts`**

```ts
export default ({ env }) => ({
  email: {
    config: {
      provider: 'strapi-provider-email-azure-acs',
      providerOptions: {
        connectionString: env('ACS_CONNECTION_STRING'),
      },
      settings: {
        defaultFrom: env('EMAIL_FROM'),
        defaultReplyTo: env('EMAIL_FROM'),
      },
    },
  },
});
```

Restart Strapi, open **Settings > Email**, click **Test connection**, then send yourself a test email. That's it.

Rather not keep a key in `.env`? Use managed identity instead:

```ts
providerOptions: {
  auth: { type: 'managedIdentity', endpoint: env('ACS_ENDPOINT') },
},
```

## Sending email from your code

```ts
await strapi.plugin('email').service('email').send({
  to: 'jane@example.com',
  subject: 'Thanks for applying',
  html: '<p>We got your application.</p>',
  attachments: [{ filename: 'resume.pdf', content: pdfBuffer }],
});
```

If something goes wrong, `send()` throws an `EmailError` with a `code` (`INVALID_MESSAGE`, `SEND_FAILED`, `TIMEOUT`), the HTTP status and the ACS operation id, so you can find the message in your Azure logs.

## More

- [Configuration reference](docs/configuration.md): every option, all sign-in methods, error codes, troubleshooting, and moving over from `strapi-provider-email-azure`.
- [Security](docs/security.md): how it protects you, and its OWASP Top 10 review.
- [Development](docs/development.md): running the tests and the playground used to record the video above.

## Support this project

This provider is free and built in my spare time. If it saves you a day of wiring up Azure email, please consider [sponsoring me on GitHub](https://github.com/sponsors/giri943). It keeps fixes coming.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/giri943/strapi-provider-email-azure-acs/issues). Please report security problems privately through [GitHub security advisories](https://github.com/giri943/strapi-provider-email-azure-acs/security/advisories/new), not in a public issue.

## License

MIT
