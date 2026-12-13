# API

One client for every model key you own. Paste a key, see every model it reaches, pick one, chat.

Static site. No build step, no framework, no dependencies, no analytics.

## Where your keys live

- Keys are stored on this device only, inside an encrypted store: AES-GCM with a fresh IV on every save, a random data key, and a key-encryption key derived from your passphrase with PBKDF2-HMAC-SHA-256 (310,000 iterations, random salt). Ciphertext and KDF parameters live in IndexedDB; the working key exists only in memory.
- Keys are sent only as authentication to the address you configured for that key. Never to us, never to a third party.
- The app asks for the passphrase on cold start, locks itself after 5 minutes idle or 1 minute in the background, and can be locked by hand.
- There is no recovery. A forgotten passphrase means pasting the keys in again. You can change the passphrase at any time without losing anything.

## What it refuses to do

- It will not send a key anywhere but the origin you configured. Every request is checked against that origin before it leaves, and redirects are refused outright so a key cannot be forwarded to another host.
- It never calls a URL that came from a provider response. Polling addresses are built here from your base URL plus a validated task id.
- It refuses http base URLs, addresses carrying a username, password, query string or fragment, and it shows the destination host before saving, with a confirmation for private or plain-http destinations.

## Screens

- **Keys**: add (name, provider, base URL, key), several at once, edit, delete, storage report, lock now.
- **Models**: every model each key returns, as tiles with a generated icon, grouped by key, searchable, tagged chat / image / video. A plus in the group header adds a model by hand for providers with no list endpoint.
- **Chat**: bubbles, streamed replies, stop, tap to copy, attachments (image, text file), voice notes, history per model.

## Providers with automatic discovery

| Provider | Discovery call |
| --- | --- |
| OpenAI-compatible | `GET {base}/models` |
| Google Gemini | `GET {base}/models?pageSize=200` |
| Anthropic | `GET /v1/models` |
| BytePlus ModelArk | `GET {base}/models` |
| WaveSpeed (image + video) | `GET {base}/models` |
| WaveSpeed LLM | `GET {base}/models` |
| Runware | `POST /v1` with `modelSearch` |

## Deploy (GitHub Pages)

1. Create a public repository named `api`.
2. Upload every file in this folder to the root of the repo.
3. Settings -> Pages -> Source: Deploy from a branch -> `main` / ` (root)`.
4. The app is then at `https://<user>.github.io/api/`.
5. Open it on the phone, menu -> Add to Home screen.

## Relay (optional)

Some providers answer the real request but refuse the browser's preflight, so the browser blocks everything. A relay fixes that.

1. Paste `relay-worker.js` into the Cloudflare dashboard as a Worker (Workers -> Create -> paste -> Deploy). Free plan is enough.
2. Open the app, tap Relay on the Keys screen, paste the worker address (for example `https://api-relay.yourname.workers.dev`), save.
3. Every provider request now goes through it. The relay forwards your key to the provider you chose and stores nothing; it refuses any destination that is not on its list, and it does not log headers or bodies.

Leave the field empty to talk to providers directly.

## Notes

- Video and image models return a link; a clip can be several MB.
- Nothing is retried automatically except model listing and job polling, so a failed chat never costs twice.
- A media job is remembered with its provider, model, task id and start time, so it can be picked up again after the app is closed.
