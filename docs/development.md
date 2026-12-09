# Development

```bash
yarn install
yarn verify   # typecheck, tests, build
```

## Playground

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
