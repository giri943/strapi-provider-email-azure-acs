# strapi-provider-email-azure-acs

Email provider for **Strapi v5** that sends through **Azure Communication Services (ACS) Email**.

<p align="center">
  <a href="https://github.com/giri943/strapi-provider-email-azure-acs/blob/main/assets/video/demo.mp4">
    <img src="https://raw.githubusercontent.com/giri943/strapi-provider-email-azure-acs/main/assets/video/demo.webp" alt="Demo on Strapi 5.66 in four steps: add the provider in config/plugins.ts, Test connection in Settings > Email reports Connected, send a test email, and the email arrives with a verified signature and tracking off" width="800">
  </a>
  <br>
  <sub>Strapi 5.66: the config, <b>Test connection</b>, a test email, and the email arriving. Recorded with the <a href="#playground">playground</a> against a local ACS stand-in, so no real email was sent. <a href="https://github.com/giri943/strapi-provider-email-azure-acs/blob/main/assets/video/demo.mp4">Watch the full video</a>.</sub>
</p>

- **Works with everything that uses Strapi's email plugin**: password resets, the admin's *Send test email* button, two-factor plugins such as [`strapi-plugin-mfa`](https://www.npmjs.com/package/strapi-plugin-mfa), and your own `strapi.plugin('email').service('email').send()` calls.
- **Every ACS auth method**: connection string, endpoint + access key, managed identity, workload identity, service principal, `DefaultAzureCredential`, or your own `TokenCredential`.
- **Attachments** in the Strapi / nodemailer shape (`filename`, `content`) or the ACS shape (`name`, `contentInBase64`), including inline images.
- **Safe by default**: validates every address, header and attachment, refuses header injection, never reads files from a path or URL, keeps access keys and recipient addresses out of error messages, and turns off open and click tracking.
- **Test connection** in *Settings > Email* checks the credentials without sending anything, and *Provider capabilities* shows the ACS host and how the provider signs in (Strapi 5.5x and later).
- **Clear failures**: bad config stops Strapi at startup with a message naming the field; failed sends throw an `EmailError` with a code, the HTTP status and the ACS operation id.
- Stable Azure SDK (`@azure/communication-email` 1.1+), TypeScript types, tested with the real SDK.

Requires Node.js 20+ and Strapi 5.

## Install

```bash
npm install strapi-provider-email-azure-acs
# or
yarn add strapi-provider-email-azure-acs
```

## Quick start

1. In the Azure portal, open your Communication Services resource and copy a connection string from **Settings > Keys**.
2. Connect an Email Communication Services domain to the resource and note a sender address on it, e.g. `DoNotReply@yourdomain.com`.
3. Add to `.env`:

   ```bash
   ACS_CONNECTION_STRING=endpoint=https://<resource>.communication.azure.com/;accesskey=<key>
   EMAIL_FROM=DoNotReply@yourdomain.com
   ```

4. Add to `config/plugins.ts`:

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

5. Restart Strapi, open **Settings > Email** in the admin, click **Test connection**, then send a test email.

## Options

### `providerOptions`

| Option | Type | Default | Description |
|---|---|---|---|
| `connectionString` | string | — | Connection string from the ACS resource. Shorthand for `auth: { type: 'connectionString' }`. A string pasted without its leading `endpoint=` is fixed for you. |
| `auth` | object | — | Any other way to sign in. See [Authentication](#authentication). Set `connectionString` or `auth`, not both. |
| `allowedSenders` | string[] | `[]` | Addresses `from` may use. `settings.defaultFrom` is always allowed. Empty means any sender; ACS still only sends from verified domains. |
| `disableUserEngagementTracking` | boolean | `true` | Asks ACS not to track opens and clicks. Can be overridden per message. |
| `waitUntilDone` | boolean | `true` | `true`: `send()` resolves once ACS has accepted the message, so failures reach the caller. `false`: resolves as soon as it is queued. |
| `sendTimeoutMs` | number | `60000` | Give up after this long. The message may still go out; the error says so and names the operation id. |
| `pollIntervalMs` | number | `1000` | How often to check the send status. |
| `maxRetries` | number | `3` | Retries for network errors, `429` and `5xx`, done by the Azure SDK with backoff. |
| `maxRecipients` | number | `50` | Most recipients across `to`, `cc` and `bcc` (the ACS default limit). |
| `maxMessageBytes` | number | `10485760` | Largest request, attachments included (the ACS default limit of 10 MB). |

Booleans and numbers also accept strings such as `'false'` or `'5000'`, so they can come straight from `env()`.

### `settings`

| Setting | Required | Description |
|---|---|---|
| `defaultFrom` | yes | Sender used when a message has no `from`. Must be on a domain connected to your ACS resource. |
| `defaultReplyTo` | no | Reply-to used when a message has no `replyTo`. One address or a list. |

ACS takes the sender's display name from the domain's **MailFrom** settings in Azure, not from the message, so `"Name <address>"` in `from` uses only the address.

## Authentication

```ts
// Connection string (shorthand)
providerOptions: { connectionString: env('ACS_CONNECTION_STRING') }

// Endpoint + access key
auth: { type: 'accessKey', endpoint: env('ACS_ENDPOINT'), accessKey: env('ACS_ACCESS_KEY') }

// Managed identity (Azure App Service, VM, Container Apps); clientId for a user-assigned identity
auth: { type: 'managedIdentity', endpoint: env('ACS_ENDPOINT'), clientId: env('AZURE_CLIENT_ID') }

// Workload identity (AKS)
auth: { type: 'workloadIdentity', endpoint: env('ACS_ENDPOINT') }

// Service principal
auth: {
  type: 'servicePrincipal',
  endpoint: env('ACS_ENDPOINT'),
  tenantId: env('AZURE_TENANT_ID'),
  clientId: env('AZURE_CLIENT_ID'),
  clientSecret: env('AZURE_CLIENT_SECRET'),
}

// DefaultAzureCredential: environment, workload identity, managed identity, Azure CLI…
auth: { type: 'defaultAzureCredential', endpoint: env('ACS_ENDPOINT') }

// Your own credential
auth: { type: 'tokenCredential', endpoint: env('ACS_ENDPOINT'), credential: myCredential }
```

`endpoint` is the resource URL, e.g. `https://<resource>.communication.azure.com`. It must use `https`.

With Microsoft Entra ID (every type except `connectionString` and `accessKey`), give the identity a role on the ACS resource that allows sending email, such as **Contributor**, or a narrower custom role.

## Sending email

```ts
await strapi.plugin('email').service('email').send({
  to: 'jane@example.com',                 // or 'Jane <jane@example.com>', a comma-separated list,
                                          // { address, displayName }, { email, name } or an array
  cc: ['a@example.com', 'b@example.com'],
  bcc: 'audit@example.com',
  replyTo: 'support@example.com',
  subject: 'Your application',
  text: 'Plain-text version',
  html: '<p>HTML version</p>',
  attachments: [
    { filename: 'resume.pdf', content: pdfBuffer, contentType: 'application/pdf' },
    { filename: 'logo.png', content: pngBuffer, cid: 'logo' },  // inline: <img src="cid:logo">
  ],
  headers: { 'X-Campaign': 'onboarding' },
});
// => { messageId: '…', status: 'Succeeded' }
```

At least one of `text` or `html` is required. Attachment content can be a `Buffer`, a `Uint8Array`, a string (with `encoding`, default `utf8`), or base64 in `contentInBase64`. The content type is taken from the file extension when not given.

### Checking the connection

On Strapi 5.5x and later, **Settings > Email > Test connection** calls the provider's `verify()`. You can also call it from code, for example in a health check:

```ts
await strapi.plugin('email').provider.verify(); // throws EmailError('CONNECTION_FAILED') when ACS refuses the credentials or cannot be reached
```

It sends nothing. It asks ACS for the status of an operation id that is not a GUID: ACS checks the credentials first (`401` when they are wrong) and only then refuses the id (`400`), so the answer takes well under a second.

### Errors

`send()` throws an `EmailError`:

| `code` | Meaning |
|---|---|
| `INVALID_MESSAGE` | The message was refused before anything was sent: bad address, missing subject or body, unsafe header or attachment, too many recipients, too large. |
| `SEND_FAILED` | ACS refused the request or reported the send as failed. `details.statusCode` and `details.azureCode` say why. |
| `TIMEOUT` | No answer within `sendTimeoutMs`. ACS may still deliver it. |
| `CONNECTION_FAILED` | From `verify()`: ACS refused the credentials (`details.statusCode` 401 or 403), rate-limited the check, or could not be reached. |

`details.operationId` is the id the provider gave ACS, so you can find the message in ACS logs. Error messages never contain access keys, signatures or full recipient addresses (`j***@example.com`).

```ts
import { EmailError } from 'strapi-provider-email-azure-acs';

try {
  await strapi.plugin('email').service('email').send(message);
} catch (error) {
  if (error instanceof EmailError && error.code === 'TIMEOUT') {
    // maybe sent: do not retry blindly
  }
  throw error;
}
```

The provider does not resend a message itself: if ACS accepted a message but the answer was lost, sending it again would deliver it twice. The Azure SDK retries only requests that failed before ACS accepted them.

## Migrating from `strapi-provider-email-azure`

| Old | New |
|---|---|
| `provider: 'strapi-provider-email-azure'` | `provider: 'strapi-provider-email-azure-acs'` |
| `providerOptions.endpoint` (a connection string) | `providerOptions.connectionString` |
| `providerOptions.useManagedIdentity` + `identityClientId` | `auth: { type: 'managedIdentity', endpoint, clientId }` |
| `settings.defaultFrom` | `settings.defaultFrom` |

Message fields stay the same. The differences: this package uses the stable Azure SDK instead of a nightly build, declares every dependency, keeps keys out of errors, and validates input.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Startup error starting with `[strapi-provider-email-azure-acs]` | Invalid or missing option. | The message names the field. The value is never printed. |
| `SEND_FAILED`: the sender domain is not linked | The sender's domain is not connected to this ACS resource. | Connect the Email Communication Services domain under **Email > Domains** of the ACS resource. |
| `SEND_FAILED`: invalid sender user name | The part before `@` is not set up on the domain. | Use an address listed under the domain's **MailFrom addresses**. |
| `SEND_FAILED` with `statusCode: 401` | Wrong access key, or the identity lacks permission. | Copy a fresh connection string, or assign a role on the ACS resource. |
| `SEND_FAILED` with `statusCode: 429` | ACS sending limits reached. | Request higher limits from Azure support; new resources start low. |
| Sent, but nothing arrives | Spam filtering or an unverified custom domain. | Check SPF, DKIM and DMARC on the domain, and the recipient's junk folder. |
| Strapi says `Could not load email provider` | The package is not installed where Strapi runs. | Install it in the Strapi project and rebuild. |

## Development

```bash
yarn install
yarn verify   # typecheck, tests, build
```

### Playground

`playground/` is a Strapi 5 app wired to this provider, with a local stand-in for the ACS Email API. The stand-in speaks the same protocol as ACS, checks each request's HMAC signature, and shows what arrived in an inbox page. It never sends real email.

```bash
yarn build
cd playground
npm install
npm run build
npm run acs:stand-in      # prints the ACS_CONNECTION_STRING and NODE_EXTRA_CA_CERTS to use
# in another terminal, with those two variables and EMAIL_FROM=DoNotReply@example.com:
npm run develop           # admin on http://localhost:1337/admin, inbox on https://localhost:8443/inbox
```

To use a real ACS resource instead, copy `.env.example` to `.env` and fill in your connection string and a sender on a verified domain.

`npm run demo:record` starts both on port 1338, signs in a local demo admin and captures the footage with headless Chrome or Edge, then edits it into the README video (`demo/compose.html` lays out titles, camera moves and captions). After changing the edit, `npm run demo:compose` renders it again without re-capturing.

## Security

See [docs/security.md](docs/security.md) for the threat model and the OWASP Top 10 review. Report vulnerabilities through GitHub's private vulnerability reporting, not a public issue.

## License

MIT
