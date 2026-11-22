# AitherPath AI Assistant Agent

[![CI](https://github.com/JonasChenJusFox/AitherPath-CloudflareAI/actions/workflows/ci.yml/badge.svg)](https://github.com/JonasChenJusFox/AitherPath-CloudflareAI/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0.3-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8.1.0-646CFF?logo=vite&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)

**AitherPath AI Assistant Agent** is AitherPath's AI career copilot built on Cloudflare. Users chat with the assistant to find current opportunities and coordinate the communication, calendar events, contacts, and preferences around their job search. The agent calls real tools backed by the Jooble and Google APIs.

- Product: **AitherPath AI Assistant Agent**
- Company: **AitherPath**
- Repository: **AitherPath-CloudflareAI**

The assistant uses OpenAI as its primary model provider, with Workers AI available as an explicit fallback. It supports typed tools, durable profile memory with OpenAI Embeddings and Cloudflare Vectorize, structured resume matching, approval-gated external writes, and retryable calendar workflows.

## Deployment URLs

- Agent Worker: `https://workinghelper-agent.jonas-aitherpath.workers.dev`
- Production domain: `https://aitherpath-workinghelper.com`

The production domain is `aitherpath-workinghelper.com`. The existing `workinghelper-agent` Worker and storage bindings are retained so account chats, resumes, and durable memory stay in the same deployment.

## Tech Stack

- TypeScript
- Cloudflare Workers
- Cloudflare Agents SDK
- Cloudflare Workers AI
- OpenAI API
- OpenAI Embeddings
- Cloudflare Vectorize
- Cloudflare Browser Rendering
- Cloudflare Workflows
- Cloudflare R2
- Vercel AI SDK OpenAI provider
- Durable Objects
- React
- Vite
- Jooble API
- Google OAuth2
- Gmail API
- Google Calendar API
- Google People API
- Wrangler
- GitHub Actions

## What This Project Does

The main flow is:

```text
User
→ React chat UI
→ Cloudflare ChatAgent
→ OpenAI model (or configured Workers AI fallback)
→ typed tool selection
→ Zod input validation
→ approval gate for external writes
→ Jooble or Google API
→ structured tool result
→ final streamed response
```

Authenticated chats and durable profile memory are both scoped by the
server-verified Google OAuth subject. Anonymous use remains local to one
browser profile:

```text
Google OAuth subject (server-side)
→ Durable Object chat directory and per-chat ChatAgent
→ Chat history shared across browsers and devices signed into that account
→ Vectorize namespace: google:<subject>
→ Durable profile memory/RAG shared across that user's chats and devices

Anonymous browser session
→ local_user identifier and local chat directory
→ No cross-browser or cross-device chat synchronization
```

For a logged-in account, the left-sidebar directory and message history are
loaded from server-side Durable Objects using the verified Google subject;
the browser never chooses the account owner. Anonymous chat review metadata is
stored in local storage and is not trusted as an authenticated identity or
memory owner.

Chats created by an older release under a browser-local `local_user` identity
are not automatically visible on another browser. They must be imported once
from the original browser that still holds the legacy chat directory. The
migration is account-authenticated, bounded, sanitized, signed, short-lived,
and idempotent. After a successful import, the migrated chats use the same
Google-subject partition as newly created account chats. Clearing the original
browser storage before this one-time migration removes the only client-side
directory that identifies those legacy chats.

The important part is that job search is no longer only a normal HTTP endpoint. It is now an Agent tool. A user can ask naturally:

```text
Find frontend engineer jobs in New York
```

The model can decide to call `searchJobs`, receive job results from Jooble, and summarize them in the chat.

### Resume RAG and job evaluation

The resume matching flow uses the existing Cloudflare Vectorize binding rather than a second vector database:

```text
PDF resume
→ OpenAI structured extraction
→ Durable Object SQLite: resume_profiles (source of truth)
→ OpenAI Embeddings
→ Vectorize namespace: resume:google:<subject>
→ resolve the complete job posting
→ server-persisted searchJobs evaluation
→ deterministic score and evidence
→ Apply recommendation only when an evaluated score > 80
```

Logged-in users can select **Upload resume PDF** in the sidebar. The Worker parses the file, stores the structured profile, and indexes skills, projects, education, and experience. Job searches can include evaluations when a profile and a sufficiently complete job description are available. Missing or truncated descriptions are reported as `insufficient_job_content` with no score and an unavailable decision; they are never shown as a misleading `0/100` or Skip. A score of exactly 80 is Skip, while only a score strictly above 80 is an Apply recommendation. The score gates only the recommended-application path; it never authorizes a direct draft or final submission.

The same flow is available to an authenticated client through `POST /api/resume/parse` with `{ fileData, mediaType, fileName }`, or through `GET/PUT /api/resume/profile` for an already structured profile. `MEMORY_INDEX` is shared with personal-memory RAG but isolated by Vectorize namespace.

### Approval-gated application workflow

There are two separate entry paths for a saved resume and a supported Greenhouse or Lever application URL:

- **Recommended application:** uses a fresh, server-persisted evaluation bound to the same user, resume version, job content, and application URL. Its score must be strictly above 80.
- **Direct application:** starts only from the user's explicit request to fill/apply to that supported URL. It does not require a job description, evaluation, or score.

Both paths create the same approval-gated shadow draft:

```text
saved resume profile + original PDF in private R2
→ inspect compact, value-free control descriptors in Browser Rendering
→ deterministic field mapping
→ strict-schema OpenAI mapping for ambiguous fields
→ execute control-specific adapters for text, native/ARIA selects, multi-selects, dates, radio/checkbox controls, and files
→ add repeatable education or experience rows one at a time, verify the row-count postcondition, then re-observe the page
→ verify each resulting control state and record value-free operation telemetry
→ durably pause for missing, legal, salary, sponsorship, or demographic answers
→ continue through non-final Next/Continue actions
→ pause for manual CAPTCHA takeover when required
→ require explicit one-time approval at the final Submit action
→ submit or cancel
```

Cloudflare Workflows persists the run across retries and user pauses. A question checkpoint waits for user input for up to eight minutes, within the Browser Run safety window, and a supplied answer resumes the saved run rather than starting the application again. Every question, takeover, retry, and approval response must carry the current, exact `interruptId`; stale or mismatched responses fail closed. The corresponding Workflow event types are `application-answer-<runId>-<interruptId>`, `application-takeover-<runId>-<interruptId>`, `application-retry-<runId>-<interruptId>`, and `application-approval-<runId>-<interruptId>`.

CAPTCHA is never solved or bypassed by the agent. The workflow exposes Live View for manual takeover and then re-observes the same Browser Run session after the user confirms completion. If that original browser context has expired and an observe/fill retry is explicitly resumed, the workflow may open a replacement session; an uncertain Next result keeps its existing session so the next cycle can inspect what happened before acting again.

The Workflow acquires one Browser Run session in a separate durable step and persists its ID before any page or model processing starts. Observe-and-fill uses zero automatic retries; a failure creates a durable retry checkpoint requiring user consent and reuses that persisted session. Only a session-unavailable diagnosis can replace it, after the old session is explicitly closed. State-changing Next and Submit steps also use zero automatic retries. If a Next result is uncertain, the workflow pauses and re-observes before another click; if a Submit result is uncertain, it stops at review rather than risking a duplicate application. Terminal cleanup sends CDP `Browser.close` and clears the stored capability only after the provider confirms closure. Submit is unavailable until the final action is visible and the user provides the matching one-time approval token. A run is reported as submitted only when the destination supplies explicit receipt evidence or a verified post-submit page transition. A match score is only an eligibility gate and never authorizes submission by itself.

For a deterministic blocked-application demonstration, log in with Google and choose **Run blocked-application demo** in the application panel. No resume upload is required: the lab uses a synthetic local-only applicant profile. The self-contained `/demo/application-form` route exercises an ARIA combobox/listbox, a skills multi-select, radio/checkbox and date controls, and dynamically added experience and education rows. It then pauses for a custom screening answer, requires a simulated manual security check in the same Live View session, reaches the explicit final-approval checkpoint, and returns the fixed receipt `AITHERPATH-DEMO-0001` only after approval. The demo has no external form action, does not read the user's saved resume, and never sends information to an employer.

## Project Structure

```text
.
├── src/
│   ├── agent/         # Model provider, prompt, intent routing, tools, confirmation
│   ├── auth/          # Google OAuth redirect, callback, token exchange
│   ├── google/        # Gmail, Calendar, and People API helpers
│   ├── routes/        # Direct HTTP API routes
│   ├── schemas/       # Zod validation schemas
│   ├── storage/       # Session and storage helpers
│   ├── resume/        # Structured resume schema and Vectorize indexing
│   ├── applications/  # ATS detection, field mapping, and browser execution
│   ├── workflows/     # Durable meeting and application workflows
│   ├── types/         # Shared TypeScript types
│   ├── utils/         # Shared API response and error helpers
│   ├── server.ts      # ChatAgent composition, storage, and Worker routes
│   ├── jobSearch.ts   # Jooble API integration
│   ├── app.tsx        # React chat UI and chat review sidebar
│   ├── client.tsx     # React entry point
│   └── styles.css     # UI styles
├── public/
│   └── favicon.ico
├── wrangler.jsonc     # Cloudflare Worker, AI, Durable Object config
├── package.json
├── tsconfig.json
└── .github/workflows/
    └── ci.yml
```

## Local Development

Install dependencies:

```bash
npm install
```

Run locally:

```bash
npm run dev
```

Open:

```text
http://localhost:5173/
```

Run checks:

```bash
npm run check
```

Run tests only:

```bash
npm run test
```

## Model Provider Configuration

OpenAI is the default provider. `OPENAI_API_KEY` is read only by the Worker and must never be exposed to React, placed in `wrangler.jsonc`, or committed.

Local `.dev.vars` configuration:

```text
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-5.4-mini
LLM_PROVIDER=openai
```

Production secret:

```bash
npx wrangler secret put OPENAI_API_KEY
```

`OPENAI_MODEL` and `LLM_PROVIDER` are non-secret variables configured in `wrangler.jsonc`. Supported provider values are:

- `openai`: requires `OPENAI_API_KEY`; no silent fallback occurs after OpenAI authentication, billing, rate-limit, or provider failures.
- `workers-ai`: uses the existing Cloudflare `AI` binding and `@cf/moonshotai/kimi-k2.6`.

Both providers use the same system prompt, active-tool routing, typed registry, validation, step limit, and approval mechanism.

## Environment and Secrets

The job search tool needs a Jooble API key. Google OAuth, Gmail, Calendar, and Contacts need a Google Cloud OAuth client.

For local development, copy `.dev.vars.example` to the ignored `.dev.vars` file and fill in local values:

```text
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-5.4-mini
LLM_PROVIDER=openai
JOOBLE_API_KEY=your_jooble_api_key
GOOGLE_CLIENT_ID=your_google_oauth_client_id
GOOGLE_CLIENT_SECRET=your_google_oauth_client_secret
GOOGLE_REDIRECT_URI=http://localhost:5173/auth/google/callback
```

For Cloudflare production, set these secrets:

```bash
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put JOOBLE_API_KEY
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REDIRECT_URI
```

For production, `GOOGLE_REDIRECT_URI` should be:

```text
https://aitherpath-workinghelper.com/auth/google/callback
```

Expected Google secret shapes:

```text
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_google_oauth_client_secret
GOOGLE_REDIRECT_URI=https://aitherpath-workinghelper.com/auth/google/callback
```

Do not commit `.dev.vars`, `.env`, or API keys.

## Google OAuth Setup

The current Gmail account for OAuth testing is:

```text
fishlikescat@gmail.com
```

Use this account as the Google Cloud Console support email and OAuth test user if it is the account you can access.

Required Google Cloud setup:

```text
Google Cloud Console
→ Create/select project: AitherPath AI Assistant Agent
→ Enable Gmail API
→ Enable Google Calendar API
→ Enable People API
→ OAuth consent screen
→ Add test user
→ Create OAuth Client ID
→ Application type: Web application
→ Add redirect URI: https://aitherpath-workinghelper.com/auth/google/callback
```

Required OAuth scopes:

```text
openid
email
profile
https://www.googleapis.com/auth/gmail.readonly
https://www.googleapis.com/auth/gmail.send
https://www.googleapis.com/auth/calendar.events
https://www.googleapis.com/auth/contacts.readonly
```

If you previously connected Google, click `Switch account` once and grant the Calendar and Contacts scopes when prompted.

Implemented routes:

| Route                       | Purpose                                      |
| --------------------------- | -------------------------------------------- |
| `GET /auth/google`          | Redirects the user to Google OAuth           |
| `GET /auth/google/callback` | Exchanges the OAuth code for tokens          |
| `GET /auth/google/logout`   | Clears local Gmail token cookies             |
| `GET /api/gmail/status`     | Checks whether Gmail is configured/connected |
| `GET /api/gmail/inbox`      | Reads recent Gmail inbox messages            |
| `POST /api/gmail/send`      | Sends a plain-text Gmail message             |

OAuth tokens are stored in secure HttpOnly cookies for the current demo. Access-token cookies expire slightly before Google's reported expiry so the Worker can refresh before a request fails in transit. A production version should move refresh tokens into encrypted server-side storage.

Send a test email from the command line after connecting Gmail in the browser:

```bash
WORKINGHELPER_COOKIE='paste_the_workinghelper_cookie_header_here' \
  npm run send:test-email -- recipient@example.com "AitherPath AI Assistant Agent test" "Hello from AitherPath AI Assistant Agent."
```

The script calls `POST /api/gmail/send`, so it uses the same Gmail OAuth flow as the web app.

## Agent Tools

The LLM can call only tools registered in `src/agent/toolRegistry.ts`. Each tool has a bounded Zod schema, input normalization, a focused description, and a structured success or safe error result.

Read-only tools:

- `searchJobs`
- `listGmailInbox`
- `listTodayCalendarEvents`
- `listCalendarEventsByDate`
- `listGoogleContacts`
- `searchGoogleContacts`

State-changing tools:

- `sendGmailEmail` — always requires approval
- `createCalendarEvent` — always requires approval
- `saveSessionMemory` — requires an explicit request to remember, but not a second approval

Calendar and Contacts are available through both the existing direct HTTP APIs and LLM-driven Agent tools.

### Confirmation Flow

Email sending and calendar creation use AI SDK tool approval plus a Durable Object confirmation record:

```text
Model proposes a complete write action
→ server validates and normalizes arguments
→ pending action is stored for the current ChatAgent session
→ UI shows recipient/event, dates, time zone, and other relevant fields
→ user chooses Confirm action or Cancel
→ approved tool call must match the stored tool name and exact arguments
→ action executes at most once
→ provider result returns to the model
→ model streams the final user-facing result
```

Pending confirmations expire after 10 minutes. A changed action cancels the older preview, records are isolated by chat session, and completed or retried approvals cannot execute the write twice. Read-only tools execute without confirmation.

Relative calendar dates are resolved using the saved user time zone. Calendar writes require RFC3339 timestamps with offsets, a valid IANA time zone, and an end time after the start time.

## Google Integration APIs

These endpoints are directly callable and require a connected Google session:

| Route                       | Purpose                                     |
| --------------------------- | ------------------------------------------- |
| `GET /api/calendar/today`   | Lists today's Calendar events               |
| `GET /api/calendar/events`  | Lists Calendar events in a date range       |
| `POST /api/calendar/events` | Creates a Calendar event                    |
| `GET /api/contacts/search`  | Searches Google Contacts through People API |
| `GET /api/preferences`      | Reads persistent user preferences           |
| `PATCH /api/preferences`    | Updates persistent user preferences         |
| `GET /api/memory`           | Reads persistent session memory             |
| `POST /api/memory`          | Stores a small memory key/value pair        |

Example Calendar requests:

```bash
curl "https://aitherpath-workinghelper.com/api/calendar/today?timeZone=America/New_York&maxResults=10" \
  -H "Cookie: paste_browser_cookie_header_here"

curl -X POST https://aitherpath-workinghelper.com/api/calendar/events \
  -H "Content-Type: application/json" \
  -H "Cookie: paste_browser_cookie_header_here" \
  -d '{
    "summary": "Project meeting",
    "description": "Weekly project sync",
    "startDateTime": "2026-07-15T14:00:00-04:00",
    "endDateTime": "2026-07-15T15:00:00-04:00",
    "timeZone": "America/New_York",
    "attendeeEmails": ["person@example.com"],
    "sendUpdates": "all"
  }'
```

Example Contacts and memory requests:

```bash
curl "https://aitherpath-workinghelper.com/api/contacts/search?q=Jonas&pageSize=10" \
  -H "Cookie: paste_browser_cookie_header_here"

curl -X PATCH https://aitherpath-workinghelper.com/api/preferences \
  -H "Content-Type: application/json" \
  -H "Cookie: paste_browser_cookie_header_here" \
  -d '{"timeZone":"America/New_York","defaultMeetingDurationMinutes":30}'

curl -X POST https://aitherpath-workinghelper.com/api/memory \
  -H "Content-Type: application/json" \
  -H "Cookie: paste_browser_cookie_header_here" \
  -d '{"key":"job_search_goal","value":"Frontend roles in New York"}'
```

SQLite remains the source of truth for structured profile memory. Memory text is embedded with OpenAI Embeddings and indexed in Cloudflare Vectorize; chat turns retrieve only the most relevant top-K memories instead of exporting the entire SQLite table into every prompt. Contact search results are not persisted.

## Deployment

Deploy to Cloudflare:

```bash
npm run deploy
```

Before the first deployment that uses RAG and application filling, create the Vectorize index and private resume bucket once, then configure the encryption secret used by durable workflows:

```bash
npx wrangler vectorize create aitherpath-memory --dimensions=1536 --metric=cosine
npx wrangler r2 bucket create aitherpath-resumes
npx wrangler secret put OAUTH_TOKEN_ENCRYPTION_KEY
```

`RESUME_FILES` is an R2 binding, not an API secret. Wrangler and the deployed Worker access it through the binding in `wrangler.jsonc`; no R2 access key is required. After enabling this flow, authenticated users must upload their PDF again so the original file is available for ATS upload.

The deployed Worker uses:

- `ChatAgent` Durable Object for agent state
- OpenAI API as the default LLM provider
- `AI` binding for the optional Workers AI fallback
- `MEMORY_INDEX` Vectorize binding for semantic memory retrieval
- `SCHEDULE_MEETING_WORKFLOW` durable Workflow binding for multi-step meeting automation
- `FORM_FILL_WORKFLOW` durable Workflow binding for retryable, approval-gated application drafts
- `BROWSER` binding for Greenhouse and Lever form inspection and filling
- `RESUME_FILES` private R2 binding for original resume PDFs
- `OPENAI_EMBEDDING_MODEL` (default `text-embedding-3-small`)
- `OAUTH_TOKEN_ENCRYPTION_KEY` secret for encrypted Durable Workflow OAuth refresh-token recovery
- `OPENAI_API_KEY` secret for OpenAI
- `JOOBLE_API_KEY` secret for Jooble
- Google OAuth secrets for Gmail API
- Google OAuth scopes for Calendar and People API
- Static assets for the React chat UI

## Custom Domain

`wrangler.jsonc` declares `aitherpath-workinghelper.com` and `www.aitherpath-workinghelper.com` as custom domains on the existing `workinghelper-agent` Worker. The old `workinghelper.com` domain remains attached to redirect visitors to the new HTTPS domain, preserving the path and query string. The `workers.dev` URL remains available.

Complete the domain migration in this order:

1. Add `aitherpath-workinghelper.com` to the same Cloudflare account as the Worker. If the registrar is elsewhere, change its nameservers to the values assigned to this zone in Cloudflare and wait for the zone to become **Active**.
2. In Google Cloud Console, open the existing web OAuth client. Add `https://aitherpath-workinghelper.com/auth/google/callback` to **Authorized redirect URIs**. Update the consent screen's authorized domain and application URLs to `aitherpath-workinghelper.com`; if JavaScript origins are configured, add `https://aitherpath-workinghelper.com` there too.
3. Set the Worker's production callback and deploy:

```bash
printf '%s' 'https://aitherpath-workinghelper.com/auth/google/callback' | npx wrangler secret put GOOGLE_REDIRECT_URI
npm run deploy
```

Wrangler creates the custom-domain DNS records and certificates. If a conflicting DNS record already exists, review it before replacing it. Verify the homepage, the `www` and old-domain redirects, and Google login after deployment.

Users must sign in again on the new domain because browser cookies and local storage do not transfer between domains. Account-backed chats and memory remain associated with the same Google account. Anonymous chats and unimported legacy browser-local chat directories remain in the original browser storage; import legacy chats from the old domain before switching. Keep the local-development callback in `.dev.vars` as `http://localhost:5173/auth/google/callback`.

## Key Files

### `src/server.ts`

Composes `ChatAgent`, Durable Object storage, pending approvals, auth synchronization, and Worker routes.

### `src/agent/`

Contains the OpenAI/Workers AI provider factory, system-prompt builder, intent-based active-tool selection, typed registry, tool modules, safe errors, time-zone helpers, and confirmation state machine.

Available agent tools:

- `searchJobs`: searches current job postings
- `listGmailInbox`: reads recent Gmail inbox messages
- `sendGmailEmail`: sends a plain-text Gmail message after the user provides a recipient, subject, and body
- `listTodayCalendarEvents`: reads today's Calendar events in the user's time zone
- `listCalendarEventsByDate`: reads Calendar events for a resolved date
- `createCalendarEvent`: creates an approved Calendar event
- `searchGoogleContacts`: searches a connected Google Contacts account
- `listGoogleContacts`: lists Google Contacts
- `saveSessionMemory`: saves an explicitly requested stable preference or goal
- `scheduleMeetingWorkflow`: runs contact lookup → availability check → calendar creation → Gmail notification with durable retries
- `startRecommendedApplicationDraft`: starts a draft from a fresh, server-owned evaluation whose score is strictly above 80
- `startDirectApplicationDraft`: starts a shadow-mode Greenhouse or Lever draft from the user's explicit request for the same official ATS URL, without requiring a score
- `getApplicationStatus`: reads workflow progress and missing fields
- `answerApplicationFields`: resumes a paused draft with user-confirmed answers
- `approveApplicationSubmission`: performs the final submit only after explicit approval
- `cancelApplicationDraft`: cancels a draft without submitting it
- `getCurrentWeather`: read-only weather lookup using Open-Meteo (no provider key required)

## Weather and browser-assisted job search

The weather flow is implemented in TypeScript: the agent selects a typed weather tool, executes it, observes the structured result, and continues the response. `src/weather/openMeteo.ts` contains the provider adapter and `src/agent/tools/weather.ts` exposes it to the Agent tool loop.

LinkedIn search uses Cloudflare Browser Run with Playwright instead of LinkedIn OAuth. The user manually signs in through a Browser Run Live Session; the Worker never receives a LinkedIn password. Job search continues through Jooble by default, and LinkedIn is queried only when the user explicitly requests the browser-assisted provider.

## Durable Meeting Workflow

The meeting workflow is started only for a complete meeting request with a named contact, exact start/end time, title, and time zone. Each external operation is a durable Workflow step with exponential retry:

```text
search Google Contacts
→ check Calendar availability
→ ask before overwrite when a conflict exists
→ create the calendar event
→ send the Gmail invitation notification
```

The Agent reports workflow progress, completion, and errors back over the existing WebSocket. If the user changes the contact, time, or intent before starting the workflow, the Agent should discard the old proposal and build a new one.

### `src/jobs/`

Provider adapters and the aggregator normalize results into:

```ts
type JobSummary = {
  title: string;
  company: string;
  location: string;
  link: string;
  source: "jooble" | "linkedin";
};
```

Jooble is the default provider. LinkedIn is called when the user clicks **Connect LinkedIn** in the app. The Worker creates a per-user Cloudflare Browser Run session, opens a short-lived Live View URL for manual login, and stores the resulting session ID in the user's Durable Object. Future searches reuse that session automatically; users never copy a session ID or use a terminal. The Worker never receives a LinkedIn password or OAuth token. Browser Run sessions are time-limited, so the UI asks the user to reconnect when a session expires. Use a test LinkedIn account and follow LinkedIn's terms.

### Cloudflare Browser Run

The browser implementation uses the Cloudflare `BROWSER` binding and `@cloudflare/playwright`. The user-facing connect flow calls `POST /api/linkedin/connect/start`, which uses the Cloudflare Browser Run API to create a session with a Live View URL. Set `CLOUDFLARE_ACCOUNT_ID` and `BROWSER_RUN_API_TOKEN` as Worker secrets; the token needs Browser Rendering Write/Edit access. The browser session itself is kept per user in the ChatAgent SQLite storage and is checked by `/api/linkedin/connect/status`. Browser Run sessions are time-limited and should use a test LinkedIn account.

### `wrangler.jsonc`

Configures the Worker name, Workers AI and Browser bindings, Durable Object and SQLite migration, Vectorize index, private R2 bucket, durable Workflows, static assets, and observability.

### `src/auth/googleRoutes.ts`

Defines the Google OAuth routes, callback token exchange, Gmail inbox route, and Gmail send route.

### `src/google/gmail.ts`

Calls Gmail REST APIs with `Authorization: Bearer <access_token>`.

## Verification

Run the same checks used by CI:

```bash
npm run format
npm run lint
npm run typecheck
npm run test
npm run test:coverage
npm run build
npm run check
```

`npm run build` temporarily moves `.dev.vars` outside the project while Vite builds, then restores it. This prevents local secrets from being copied into `dist`.

## Security Notes and Current Limitations

- OpenAI and Google credentials remain server-side. Tool results never contain API keys, OAuth tokens, cookies, or raw provider error bodies.
- Logged-in chat directories, chat messages, resume data, and personal-memory RAG are partitioned by the server-verified Google OAuth subject. Anonymous chats remain local to the browser and do not follow the user to another browser or device.
- A legacy browser-local chat can be claimed only through the one-time migration flow in the original browser that still has its legacy directory. Migration payloads are bounded and sanitized, and their signed claim expires; a client-supplied `local_user` value alone is never treated as proof of account ownership.
- OpenAI Responses storage is disabled by provider options.
- Reasoning output is not sent to the browser.
- Original resume PDFs are private R2 objects and are used only for the authenticated user's application workflow. They are never exposed through a public bucket URL.
- Agent email/calendar writes require approval. The existing direct HTTP write APIs remain available for authenticated trusted clients and do not use the chat approval UI.
- Application filling is limited to standard Greenhouse and Lever HTTPS pages. Unknown and sensitive questions pause for the user, CAPTCHA requires takeover, and final submission always requires explicit approval.
- OAuth tokens are still stored in secure HttpOnly cookies for this demo. A production hardening phase should move refresh tokens to encrypted server-side storage.
- The pending-action table provides short-lived confirmation and duplicate prevention for individual writes; meeting requests use Cloudflare Workflows for durable multi-step execution and retries.
- The UI supports image attachments, but tool inputs and provider support determine how an image is used.
