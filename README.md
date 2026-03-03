# Study Agent

![npm i agents command](./npm-agents-banner.svg)

A study planning agent built on Cloudflare Agents SDK, Workers AI, Durable Objects, and React.

The app is focused on three things:

- saving study goals by course
- using saved goals to suggest what to study
- scheduling in-app study reminders

## What It Does

- Stores study goals in agent state
- Retrieves saved goals when the user asks for a plan
- Schedules reminders with Cloudflare agent scheduling
- Shows reminder events in-app through a toast and a `Recent reminders` panel
- Keeps each browser on its own agent instance by storing a stable session ID in `localStorage`

## Current Tools

The agent currently exposes these tools:

- `getStudyGoals` — retrieve saved study goals
- `setStudyGoal` — save a study goal for a course in minutes per week
- `scheduleTask` — create a study reminder for a future time
- `getScheduledTasks` — list user-created study reminders
- `cancelScheduledTask` — cancel a user-created study reminder by ID
- `getUserTimezone` — browser-provided timezone for time-aware scheduling
- `calculate` — arithmetic helper with approval for large inputs

Internal runtime schedules are filtered out of the user-facing reminder list.

## Example Prompts

- `Set a study goal for Biology: 180 minutes per week`
- `What should I study today based on my goals?`
- `Remind me in 30 seconds to review flashcards`
- `What reminders do I have scheduled?`
- `Cancel reminder <task-id>`

## Quick Start

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

## Deploy

```bash
npm run deploy
```

After deploying, open the deployed URL and test from that live app.

## How Reminders Work

- The model uses `scheduleTask`
- The server schedules `executeTask`
- When the reminder fires, the agent broadcasts a `scheduled-task` event
- The client shows an in-app toast and adds the reminder to `Recent reminders`

This is not a push notification, email, SMS, or OS notification. The page must be open and connected to receive the live event.

## Session Model

This MVP is private per browser, not per authenticated account.

- A browser-scoped session ID is stored in `localStorage`
- That session ID is used as the agent instance name
- Chat history, goals, and reminders are isolated per browser session

If you want cross-device memory, replace the local session ID with a real authenticated user ID.

## Project Structure

```text
src/
  server.ts    # Agent tools, state, and scheduling
  app.tsx      # React chat UI
  client.tsx   # React entry point
  styles.css   # Tailwind + Kumo styles
```

## Implementation Notes

- Study goals are stored in typed agent state via `this.state` and `this.setState()`
- The agent extends `AIChatAgent<Env, ChatState>`
- Reminder broadcasts are intentionally separate from chat history to avoid re-trigger loops
- User reminder payloads are prefixed and filtered so internal schedules do not show up in `getScheduledTasks`

## Useful Commands

```bash
npx wrangler dev
npx wrangler deploy
npx wrangler types
npx tsc --noEmit
```

Run `npx wrangler types` after changing bindings in `wrangler.jsonc`.

## Stack

- Cloudflare Agents SDK
- Cloudflare Workers AI
- Durable Objects / SQLite-backed agent persistence
- React
- Kumo UI
- TypeScript

## License

MIT
