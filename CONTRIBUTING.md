# Contributing

Fork the repository, create a focused branch, and submit a pull request explaining what changed and why.

Run the checks relevant to your change:

```bash
npm ci
npx tsc --noEmit
npm run lint
npm test
npm run build
```

Never commit credentials, `.env.local`, production data, user data, deployment exports, or private runtime state. Keep examples synthetic and use placeholder hosts and identifiers.

By contributing, you agree that your contribution is licensed under Apache-2.0.
