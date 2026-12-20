# Rutuja Backend — Frontend Integration Guide

This document is the contract for building the frontend (Expo / React Native / web) against the Rutuja chat backend.

## 1. What the backend is

- **Runtime:** Node.js + Express (`server.js`)
- **Start command:** `node server.js`
- **Database:** PostgreSQL when `DATABASE_URL` is set; JSON/JSONL file fallback when it is not
- **LLM access:** server-side only, through an OpenAI-compatible chat-completions provider
- **Frontend responsibility:** render chat, send user messages, poll for new/proactive replies, manage profile display, ratings, push-token registration, and local caching
- **Backend responsibility:** persona prompt, rolling memory, reply generation, retries/queue, proactive messages, IST time handling, cadence/cooldowns, push sending

> Never put the LLM API key in the frontend. The frontend only talks to this backend.

`bot.js` is a separate local WhatsApp Web bot (`whatsapp-web.js`, QR login). It is **not** the Render production entrypoint.

## 2. URLs and local development

Production (Render):

```text
https://chat-service-api-v5xl.onrender.com
```

Local development:

```text
http://localhost:3000
```

Recommended frontend config:

```ts
export const API_BASE_URL = 'https://chat-service-api-v5xl.onrender.com';
```

Do not add a trailing slash.

Local backend quick start:

```bash
npm install
cp .env.example .env   # then fill real values locally only
npm run db:migrate     # optional: applies schema + seeds prompt/persona/life-context files into Postgres
npm start
```

Health checks:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/
```

## 3. Render deployment settings

| Setting | Value |
|---|---|
| Environment | Node |
| Build command | `npm install` |
| Start command | `node server.js` |
| Branch | `main` |

Important environment variables:

| Variable | Required | Notes |
|---|---:|---|
| `DATABASE_URL` | Yes for prod | PostgreSQL connection string. If unset, backend uses file fallback. |
| `XKIRO_API_KEY` | Yes | Legacy env name kept for compatibility. Value is the active LLM provider key. |
| `XKIRO_BASE_URL` | Yes | OpenAI-compatible base URL, e.g. `https://api.xkiro.com/v1` or `https://api.apinex.bond/v1`. |
| `MODEL_NAME` | Yes | Example: `qwen/qwen3.8-max-preview:free` or `free/gemini-3.8-flash`, depending on provider. |
| `REPLY_LANGUAGE_MODE` | Optional | Default in code is `en2mr`: draft in English, then naturalise to Romanized Marathi. Use `mr` for direct Marathi. |
| `TZ` | Recommended | `Asia/Kolkata`. Backend also forces IST in code for clocks shown to the model. |
| `INACTIVITY_HOURS_THRESHOLD` | Optional | Default `8` daytime hours before an inactivity nudge. |
| `PROACTIVE_MAX_PER_DAY` | Optional | Default `3` bot-initiated messages/day (IST). |
| `PROACTIVE_MIN_GAP_HOURS` | Optional | Default `4` hours between proactive messages. |
| `NUDGE_MAX_PER_DAY` | Optional | Default `1` inactivity nudge/day. |
| `CRICKET_API_KEY` | Optional | Only for live cricket-provider features. |

Auto-provided by Render: `PORT`, `RENDER_EXTERNAL_URL`.

## 4. API reference

### `GET /`

Service info.

Response:

```json
{
  "service": "Rutuja WhatsApp Bot API",
  "status": "online",
  "database": "PostgreSQL",
  "local_time": "12:03:50"
}
```

### `GET /health`

Plain text health check used by Render.

```text
OK
```

### `GET /api/keep-alive`

Keep-alive/debug endpoint.

Response:

```json
{
  "status": "alive",
  "service": "chat-service-api",
  "uptime_seconds": 1234,
  "timestamp": "2026-12-21T00:00:00.000Z"
}
```

### `GET /api/messages`

Fetch conversation history, oldest first.

Query:

| Param | Default | Range | Meaning |
|---|---:|---:|---|
| `limit` | `50` | `2..250` | Number of recent turns to return. Values are clamped. |

Example:

```bash
curl "https://chat-service-api-v5xl.onrender.com/api/messages?limit=100"
```

Response:

```json
{
  "success": true,
  "count": 2,
  "messages": [
    {
      "turn_id": 101,
      "role": "user",
      "content": "Hi",
      "timestamp": "2026-12-21T00:00:00.000Z"
    },
    {
      "turn_id": 101,
      "role": "assistant",
      "content": "Hi, kay kartos?",
      "timestamp": "2026-12-21T00:00:03.000Z"
    }
  ]
}
```

Important frontend notes:

- `turn_id` is shared by a user+assistant pair. Do **not** use `turn_id` alone as a unique React key.
- Recommended key: `` `${turn_id}-${role}` `` (add index/timestamp only if you also render optimistic local messages).
- `timestamp` is ISO UTC. Display it converted to IST/device local time in the UI.
- A fresh install should fetch a deep history, e.g. `?limit=250`, then merge with local cache by key.

### `POST /api/messages`

Send a user message and get Rutuja’s reply.

Request:

```json
{ "text": "Hi, kay kartes?" }
```

Immediate success response:

```json
{
  "success": true,
  "turn_id": 102,
  "reply": "Phone baghtey, reels kartos ka?",
  "timestamp": "2026-12-21T00:00:10.000Z"
}
```

Queued response (provider temporarily failed; reply will arrive later):

```json
{
  "success": true,
  "queued": true,
  "turn_id": 102,
  "reply": null,
  "timestamp": "2026-12-21T00:00:10.000Z"
}
```

Validation error:

```json
{ "success": false, "error": "Text message is required" }
```

Frontend behavior:

- Show the user message optimistically.
- If `queued: true`, do **not** show an error. Keep polling; the assistant reply will appear in `GET /api/messages` when ready.
- While the newest turn is still from the user, show a subtle “waiting for reply…” state.
- `POST` is not idempotent. If the request times out after the server may have saved the user turn, refetch messages before resending to avoid duplicates.

Example:

```ts
const res = await fetch(`${API_BASE_URL}/api/messages`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text }),
});
const data = await res.json();
if (!data.success) throw new Error(data.error || 'Send failed');
if (data.reply) appendAssistant(data.reply);
else startPollingUntilReply(data.turn_id);
```

### `GET /api/profile`

Fetch display profile for the contact/chat header.

Response:

```json
{
  "success": true,
  "profile": {
    "name": "Rutuja 🦋",
    "phone": "+91 98765 43210",
    "about": "Busy aahe call nako karu... ✨",
    "avatar_url": "https://example.com/avatar.jpg"
  }
}
```

### `POST /api/profile`

Partially update profile display fields. Send any subset:

```json
{ "name": "Rutuja 🦋" }
```

```json
{ "avatar_url": "https://example.com/new-avatar.jpg" }
```

```json
{ "about": "Busy aahe call nako karu... ✨" }
```

Notes:

- Server profile state is in-memory and can reset on restart.
- For gallery-picked avatars, store the copied file URI locally in the app and overlay it on the server `avatar_url`.
- Name edits are display-only; they do not change the bot’s persona/system prompt.

### `POST /api/rate`

Rate an assistant reply.

Request:

```json
{
  "turn_id": 102,
  "score": 8,
  "notes": "Optional note; frontend may also store its own expected text locally"
}
```

Rules:

- `turn_id` required
- `score` required, expected `1..10`
- `notes` optional

Unlike checkboxes:

```json
{ "success": true, "message": "Turn 102 rated 8/10" }
```

If Postgres is enabled, this updates the assistant row with the same `turn_id`.

### `POST /api/push-token`

Register an Expo push token.

Request:

```json
{ "token": "ExponentPushToken[...]", "platform": "expo" }
```

Response:

```json
{ "success": true, "message": "Token registered" }
```

Frontend flow: request notification permission, get Expo token, POST it once (and again if it changes).

### `GET /api/status`

Debug/status endpoint. Useful for a dev/settings screen; normal chat UI can ignore most fields.

Response shape:

```json
{
  "active_cooldowns": "- DO NOT ask ...",
  "tokens_registered": 1,
  "last_message_at": "2026-12-21T00:00:00.000Z",
  "reply_queue": {
    "pending": 0,
    "sent": 12,
    "failed": 0,
    "total": 12,
    "store": "db"
  }
}
```

## 5. Chat rendering and polling contract

Recommended frontend behavior:

1. On chat open:
   - Load cached messages immediately if available.
   - Fetch `GET /api/messages?limit=250`.
   - Merge by `${turn_id}-${role}`; server wins on conflict.
   - Save merged history locally (cap last ~500 messages).
2. While chat is open:
   - Poll `GET /api/messages?limit=100` every ~5 seconds, plus on app focus.
   - Merge only genuinely new turns; avoid replacing the whole list with new object identities if possible.
3. Scrolling:
   - Use an **inverted FlatList** for chat (`data=[...messages].reverse()`, `inverted`).
   - Do not use `onContentSizeChange -> scrollToEnd` loops; they cause continuous scrolling/jitter.
   - New replies should appear at the visual bottom naturally.
4. Proactive messages:
   - Assistant messages can appear without a preceding user message (inactivity nudge, reminders, cricket, late queued reply).
   - Polling and/or push notifications must surface them.
5. Waiting state:
   - If the latest merged turn is `role: "user"`, show “waiting for reply…” / typing state.

## 6. Push notification payload types

Backend sends Expo push notifications for proactive/late messages. Payload `data.type` can be:

| Type | Meaning |
|---|---|
| `inactivity_nudge` | Long daytime silence check-in |
| `reminder` | Scheduled topic reminder; `data.topic` may be present |
| `cricket` | India match completed reaction; `data.match` may be present |
| `late_reply` | A queued reply finally generated; `data.queue_job` may be present |

Notification title is typically `Rutuja 🦋`; body is the short Marathi reply text.

## 7. Data model (backend storage)

PostgreSQL tables used by the backend:

| Table | Purpose |
|---|---|
| `chat_sessions` | Single default session used by the API |
| `chat_turns` | Chat history: `turn_id`, `role`, `content`, `score`, `notes`, `created_at` |
| `prompts` | Active system prompt document |
| `personas` | Persona card JSON |
| `life_contexts` | Life-story/schedule JSON |
| `chat_memory` | Rolling summary of recent conversation (server-side memory) |
| `reply_queue` | Failed/unanswered replies retried with backoff |
| `topic_cadence` | 3-day topic cooldowns |
| `scheduled_topics` | Interview/affection/workout reminder schedules |
| `cricket_matches` | Optional cricket tracker |
| `push_tokens` | Registered Expo tokens (created by notification service) |

File fallbacks exist when Postgres is not configured.

## 8. Error handling for frontend

| Situation | Backend behavior | Frontend action |
|---|---|---|
| Empty text | `400 { success:false, error:"Text message is required" }` | Disable send / show validation |
| LLM provider 429/503/timeout | Retry internally; if still failing, message is queued and POST returns `200 queued:true` | Show waiting state; keep polling |
| Queued reply later succeeds | Assistant turn is saved; optional push sent | Poll/refresh and append when seen |
| Network error before server ack | Unknown whether user turn was saved | Refetch messages before resending |
| Profile resets after restart | Server returns defaults | Overlay locally saved name/avatar |
| Render free instance sleeping | First request may be slow | Show loading; keep-alive endpoint exists |

## 9. Frontend implementation checklist

- [ ] `API_BASE_URL` configurable per environment; no trailing slash
- [ ] Default tab/route opens **Chats**, not Camera
- [ ] Chat list uses inverted list and stable keys (`turn_id-role`)
- [ ] Poll-merge instead of full replace; pause auto-scroll when user is reading old messages
- [ ] Cache last ~500 messages locally for instant cold start and fresh-install recovery
- [ ] Deep-load history on fresh install (`limit=250`)
- [ ] Show waiting-for-reply when latest turn is from user (covers queued retries)
- [ ] Profile: fetch `/api/profile`, overlay locally saved name + gallery avatar file URI
- [ ] Gallery avatar: pick image, copy into app document storage, save URI locally; presets/URL can sync `avatar_url`
- [ ] Edit contact name screen/dialog saves locally and POSTs `{name}` to `/api/profile`
- [ ] Optional per-reply rating 1–10; store expected text locally/export separately if needed
- [ ] Register Expo push token and handle notification taps by opening the chat
- [ ] Never ship LLM provider keys in the frontend bundle

## 10. Local test examples (no secrets)

```bash
curl http://localhost:3000/health
curl "http://localhost:3000/api/messages?limit=10"
curl -X POST http://localhost:3000/api/messages \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hi, kay kartes?"}'
curl http://localhost:3000/api/profile
curl http://localhost:3000/api/status
```

## 11. Current limitations to design around

- No authentication on API endpoints.
- Single default chat session.
- Server profile is in-memory; persistent profile display should be layered in the frontend.
- LLM provider is configured by legacy env names (`XKIRO_*`); values can point to XKIRO or APInex.
- Proactive cadence is capped by backend policy (default max 3/day, min 4h gap, max 1 nudge/day), but frontend should still handle unsolicited assistant turns gracefully.
