# CryptOptions

BTC options strategy analyzer. Built for Delta Exchange India, with Deribit as the volatility price-discovery reference. Single-user, browser-only, deploys to Vercel.

## What it does

- Asks you (or auto-fetches) the inputs that actually matter: spot, DVOL, IV term structure, realized vol, skew, gamma regime, max pain, funding.
- Scores premium-direction (sell vs buy vol) and direction bias.
- Builds a candidate strategy for every relevant expiry on your chosen venue.
- Shows ONE hero trade card (the winning strategy), with a comparison table for the rest.
- Snaps strikes to the nearest real listed strike on the venue you trade.
- Maintains a trade journal with manual P&L entry, win-rate, and score-vs-outcome calibration.

## Stack

- Pure HTML + CSS + vanilla JS. No framework, no build step.
- Optional Vercel serverless functions in `/api` to proxy Delta Exchange (HMAC) and any Deribit endpoint that hits CORS friction.

## Deploy

```bash
git push
```

Vercel picks it up automatically (the repo is connected). No build command required.

## Local dev

Open `index.html` in a browser. For API calls during dev:

```bash
npx serve .
# or
python -m http.server 8000
```

## Disclaimer

This is quantitative analysis output. Not financial advice. All premiums are model estimates; verify on Delta or Deribit before execution. Crypto options carry asymmetric tail risk.
