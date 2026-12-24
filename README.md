# OpsCanvas

A spreadsheet, timeline and automation canvas for operations work, with an agent that edits all three. Ask it to categorize rows, move follow-ups or add a step to a flow, then review, approve or undo what it did.

![One prompt fills the Category, Follow-Up Action and Flagged columns for ten invoices, then all 30 changes are approved](docs/demo.gif)

- `client/`: React, Vite, Tailwind and UI SDK
- `server/`: Hono API that calls the model

## Run it locally

You need Node 24, or Node 22.22 or later.

1. Install: `npm install`
2. Optional, to use a real model: `cp server/.env.example server/.env`, then add at least one API key. Without a key, answers come from a built-in mock.
3. Start: `npm run dev`, then open http://localhost:5173

The API runs on port 8787, and Vite forwards `/api` to it.

```sh
npm test            # server and client tests
npm run typecheck
npm run build       # client build goes to client/dist
```

## What it does

The GIF at the top shows the **Smart Grid**. The same rows also drive two other views.

**Action Timeline:** each row is a follow-up on a calendar. Ask the agent to reschedule them, then review the moves.

![Asked to push overdue follow-ups over 40 days to Thursday, the agent moves four of them and marks them for review](docs/timeline.gif)

**Automation Canvas:** chain triggers, filters, model steps and actions into a flow, then run it on the sheet. The Slack step is simulated; nothing is sent.

![A four-step flow narrows ten invoices to three, fills their Category and Follow-Up Action, and the results appear in the sheet](docs/automation.gif)

## Agent settings

The chips beside the agent prompt show the model, rows per batch, auto-approve and dry run. Click the model or rows chip to open the settings panel, or toggle auto-approve and dry run right there. **Agent settings** is also in Cmd+K (Ctrl+K), and the prompt takes commands such as "Switch to Gemini, set batch size to 20, and turn on auto-approve".

| Setting | What it does |
| --- | --- |
| Model | One model per provider. A model needs its provider's key on the server. |
| Batch size | Rows sent to the model at a time, 5 to 50. Every selected row is still filled. |
| Auto-approve low-risk changes | Skips review when an empty text or yes/no cell is filled. Other changes still wait for review, and all of them can be undone. |
| Dry run | Shows proposed cell and schedule changes without touching the sheet. Apply or discard them from the agent bar. Canvas edits aren't covered. |

## Chat

The **Chat** button at the top right (or "Open chat" in Cmd+K) opens a drawer beside the sheet. It logs each request for the open tab and its result: fills, timeline changes, canvas steps, flow runs and settings commands, with whether the changes are waiting for review, approved, applied or undone. **Show** jumps to the cells, timeline rows or canvas steps an entry changed. The chat takes instructions for the open tab; it doesn't answer questions yet. The log isn't kept after a reload.

## Environment variables

Server (`server/.env` locally, your host's settings in production):

| Name | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | | Enables `gpt-6-luna` |
| `ANTHROPIC_API_KEY` | | Enables `claude-haiku-5-5` |
| `GEMINI_API_KEY` | | Enables `gemini-3.5-flash-lite` |
| `OPENAI_MODEL` | `gpt-6-luna` | Use another OpenAI model |
| `OPENAI_BASE_URL` | OpenAI | Use another OpenAI-compatible API |
| `PORT` | `8787` | Port to listen on |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Sites allowed to call the API, separated by commas |
| `RATE_LIMIT_PER_MINUTE` | `60` | Agent requests per visitor per minute. The total for all visitors is 10 times this. `0` turns both off. |
| `TRUST_PROXY` | `false` | Read the visitor's address from the last `X-Forwarded-For` entry |

Client (read when the client is built):

| Name | Default | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | empty | URL of the deployed API, such as `https://api.example.com` |

## Deploy

Deploy the API first, because the client build needs its URL.

> **The API has no login.** Anyone who finds its URL can use it and spend your model credits. `CLIENT_ORIGIN` only restricts browsers. The rate limit slows abuse but doesn't stop it, so set a spending limit with each provider.

### 1. API

**Node host (Railway, Fly.io, Render and similar).** Deploy from the repo root:

```sh
npm ci --omit=dev     # install
npm start -w server   # start
```

Set at least one API key, and set `CLIENT_ORIGIN` to the client's URL. Most hosts set `PORT` for you. The health check is `GET /api/health`.

Behind a host's proxy, all visitors look like one address and share one rate limit. Set `TRUST_PROXY=true` if that proxy adds the visitor's address to the end of `X-Forwarded-For`.

**Cloudflare Workers.** The entry point is `server/src/worker.ts`:

```sh
npx wrangler deploy server/src/worker.ts --name opscanvas-api \
  --compatibility-date 2026-12-01 --var CLIENT_ORIGIN:https://your-client.example.com
npx wrangler secret put OPENAI_API_KEY --name opscanvas-api
```

Workers keep the rate limit count per instance, so it is looser there.

### 2. Client

**Vercel.** Import the repo, set **Root Directory** to `client`, and add `VITE_API_BASE_URL`. Or use the CLI:

```sh
cd client
npx vercel link
npx vercel env add VITE_API_BASE_URL production
npx vercel deploy --prod
```

`client/vercel.json` sends every path to `index.html`.

**Cloudflare Pages.** Use build command `npm run build -w client`, output directory `client/dist`, and add `VITE_API_BASE_URL`. No rewrite file is needed.

### 3. Check it

Open `https://<your-api>/api/health`; it should show `{"ok":true}`. Then open the client and run a command. If the client says it can't reach the server, check that `CLIENT_ORIGIN` matches the client's URL exactly, and rebuild the client after any change to `VITE_API_BASE_URL`.

## License

Copyright (C) 2026 Mohsin Shaikh

OpsCanvas is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (AGPL-3.0-only). You can use, change and share it. If you distribute it, or let people use a modified version over a network, you must offer them its source code under the same license.
