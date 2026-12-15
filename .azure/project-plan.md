# Project Plan

**Status**: Approved
**Created**: 2026-12-10
**Mode**: AUGMENT

---

## 1. Project Overview

**Goal**: Professionally modernize the existing ConnectNow website, installable PWA, and admin console while preserving its full scope: guest/email authentication and adult-only onboarding; profiles; random text/video matching and WebRTC; Discover; Community posts/group chat; Live rooms; wallet, virtual diamonds, gifts, daily rewards, referrals and rankings; notifications; report/block/account deletion; moderation/admin tools; and the public policy pages. Fix broken flows, improve reliability, accessibility and responsive behavior, and keep the core social experience free to use.

**App Type**: SPA + API

**API Login**: Yes

**Mode**: AUGMENT

**Deployment Plan**: No deployment plan found

---

## 2. Backend — API and real-time services

| Component | Technology |
|-----------|-----------|
| **Language** | JavaScript |
| **Runtime** | Node |
| **Framework** | Express (existing custom framework) |
| **Package Manager** | npm |
| **Test Runner** | Node.js built-in test/assert tooling (`npm test`) |
| **Mocking Library** | None currently required |
| **Test Command** | `npm test` |
| **Orchestration** | docker-compose |

Preserve the current Express 5 API, Socket.IO real-time layer, middleware, and route modules. Keep the existing SQLite datastore for this modernization; run a single app instance, persist and back up the database file, and do not scale out until a separately approved database migration addresses SQLite concurrency and shared state. Continue server-side validation, authorization, rate limiting, payment signature checks, and automated smoke/regression coverage. Keep chat, video, Community, and Live available without payment; wallet diamonds remain virtual and are used for rewards/gifts. The current UI removed recharge checkout, so any restored optional recharge flow must be explicitly gated as described below.

Retain Razorpay recharge as a planned, optional capability, but keep checkout in test mode by default and fail closed for live payments. Payment keys must remain in secret configuration, and production/live activation stays disabled until an authorized human explicitly reviews and approves the launch. Before live activation, complete webhook signature verification and idempotent fulfillment, reconciliation/refund handling, customer-facing legal/price review, and a production test checklist. Never infer approval from deployment or the presence of live credentials. Restoring recharge must not change the free core chat/video model or silently reintroduce per-connection charges.

---

## 3. Frontend — Web App

| Component | Technology |
|-----------|-----------|
| **Language** | JavaScript |
| **Framework** | Plain HTML, CSS and JavaScript (existing multi-page site and PWA shell) |
| **Package Manager** | npm |
| **Test Runner** | Node.js smoke tests (`npm test`) |
| **Mocking Library** | None currently required |
| **Test Command** | `npm test` |

Retain the public website and its About, Privacy, Terms, and Community Guidelines pages, `/app.html` PWA, and `/admin.html` console; refine existing screens rather than replacing the stack. Use the existing API and Socket.IO services as the source of live application data. Prioritize mobile-first layouts, accessible contrast and focus states, clear empty/loading/error states, and preserve the existing English/Tamil language switch.

---

## 4. Services Required

| Platform / Service | Role in App | Environment Variable | Default Value (Local) | Classification |
|---------------|------------|---------------------|----------------------|----------------|
| Existing Node.js hosting | Retain the current hosting arrangement; hosting migration or new Azure resources are not part of this website modernization. Any production host must preserve SQLite data and backups, and stay single-instance while SQLite remains in use. | `PORT`, `NODE_ENV` | `PORT=5000`, `NODE_ENV=development` | Existing; unchanged |
| Razorpay API (external payment provider) | Optional recharge checkout; use test credentials by default and keep live activation behind explicit authorized human review/approval | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PAYMENTS_LIVE_ENABLED` | Test keys unset; `PAYMENTS_LIVE_ENABLED=false` | Enhancement |

SQLite remains the selected datastore and is embedded in the current backend; it is not an Azure-managed database service. Ensure the deployed database path is on durable storage, verify backups and recovery, and document the single-instance limitation. Do not add a different database or file-storage service in this plan. No hosting migration or cloud provisioning is approved by this plan.

---

## 5. Prerequisites

### Run

| Tool | Service(s) | Installed | Version |
|------|------------|-----------|---------|
| Node.js | * | ✅ | v24.21.0 |
| npm | * | ✅ | 11.19.0 |

### Debug

| Tool | Service(s) | Installed | Version |
|------|------------|-----------|---------|
| Microsoft Edge | frontend | ✅ | 158.0.4370.61 |

All `❓` tools, if any, must be verified before proceeding. No container emulator is required for the currently selected services.

---

## 6. Design System & UI

**Component Library**: Existing custom CSS; do not add a component library unless implementation proves one is necessary
**Style Direction**: Premium dark ConnectNow with calm, high-contrast surfaces, restrained teal and violet highlights, refined depth, and a polished social-product feel. Retain the recognizable ConnectNow identity while making navigation and interactive states clear across phone, tablet, and desktop sizes.
**Typography**: Inter, system-ui, Segoe UI, sans-serif

### Color Palette

| Token | Hex | Usage |
|-------|-----|-------|
| `primary` | `#31D6C3` | ConnectNow primary actions, selected navigation, and chat/live activity |
| `accent` | `#8B7BFF` | Secondary highlights for rewards, live indicators, and premium detail |
| `surface` | `#08111E` | Main app, website, and admin backgrounds |
| `text` | `#F3F7FC` | High-contrast headings, labels, and body copy |
| `muted` | `#9AAAC0` | Supporting descriptions, timestamps, and secondary metadata |
| `border` | `#25364B` | Subtle card, navigation, and form-field separation |

### Pages

| Page | Route | Purpose | Layout |
|------|-------|---------|--------|
| ConnectNow Website | `/` | Explain the service, highlight safe community features, and direct visitors to the installable app | `header, nav, hero, grid, footer` |
| ConnectNow App | `/app.html` | Signed-in home for discovery, random chat/video, Community, Live, rewards, and account features | `header, nav, hero, grid, tabs, actions` |
| Admin Console | `/admin.html` | Review platform health, users, reports, payments, moderation, and settings | `header, nav, kpi-row, tabs, table, actions` |

### Sample Content

ConnectNow Website — feature highlights:
| Feature | Detail | State |
|---------|--------|-------|
| Random connections | Text and video matching for adults 18+ | Available |
| ConnectNow Community | Group chat with a configurable 50-member limit | Available |
| Live Rooms | Host or watch peer-to-peer live sessions; current default cap is 8 viewers | Available |

ConnectNow App — home modules:
| Module | Current value | State |
|--------|---------------|-------|
| Random Chat | Text chat · free to use; no per-connection charge | Ready |
| Discover | Online members · maximum 30 profiles returned | Data |
| Daily Rewards | 7-day reward streak · bonus diamonds | Claim available |
| Community | ConnectNow Community · up to 50 members | Open |
| Live Rooms | Host or join a room · up to 8 viewers by default | Live / waiting |
| Wallet | Bonus diamonds and gifts; optional recharge capability gated to test mode | Human review required before live payments |

Admin Console — representative operational records:
| Record | Value | Status |
|--------|-------|--------|
| Open community reports | Moderation queue with report evidence | Review required |
| Payment configuration | Razorpay integration · test mode default | Live launch gated |
| SQLite persistence | Single-instance database with backup requirement | Monitor |

Website empty-state treatment: show a clear invitation to open the app when no live rooms are listed. App loading-state treatment: skeleton cards for Discover results. Admin error-state treatment: inline retry banner for unavailable payment or report data. These are design-state examples, not claims about production records.

---

## 7. Project Structure

```text
connectnow-upload/
├── server.js                  # Express server, middleware, API and static hosting
├── db.js                      # SQLite schema and transaction helper
├── lib.js                     # Wallet, settings, report and shared helpers
├── middleware.js              # Authentication and role checks
├── sockets.js                 # Matching, chat, video signaling, group and live
├── routes/
│   ├── auth.js                # Guest, registration, login and account upgrade
│   ├── me.js                  # Profile, wallet, rewards, community and reports
│   ├── payments.js            # Razorpay order and payment verification
│   └── admin.js               # Admin, moderation, payment and settings APIs
├── public/
│   ├── index.html             # Public website
│   ├── app.html               # Installable PWA
│   ├── admin.html             # Admin console
│   ├── css/style.css          # Responsive dark theme
│   └── js/                    # PWA, API, Socket.IO and screen behavior
├── tests/smoke-test.js        # API and feature regression checks
├── .env.example               # Safe configuration template (no secrets)
└── package.json               # npm scripts and dependencies
```

---

## 8. Route Definitions

| # | Method | Path | Description | Request Body | Response Body | Status Codes |
|---|--------|------|-------------|-------------|--------------|-------------|
| 1 | GET | `/api/health` | Health check | — | `{ ok, name }` | 200 |
| 2 | POST | `/api/auth/guest` | Create age-confirmed guest account | `{ displayName, age, adult, gender }` | `{ token, user }` | 201, 400 |
| 3 | POST | `/api/auth/register` | Register email account | `{ email, password, displayName, age, adult }` | `{ token, user }` | 201, 400, 409 |
| 4 | POST | `/api/auth/login` | Sign in | `{ email, password }` | `{ token, user }` | 200, 401, 403 |
| 5 | GET | `/api/config` | Read public app and payment configuration | — | `{ packs, gifts, limits, paymentsEnabled }` | 200 |
| 6 | GET | `/api/me` | Read signed-in profile | Bearer token | `{ user }` | 200, 401 |
| 7 | GET | `/api/discover` | List available online members | Bearer token | `{ users, online }` | 200, 401 |
| 8 | GET | `/api/wallet` | Read wallet balance and transactions | Bearer token | `{ paid, bonus, total, tx }` | 200, 401 |
| 9 | POST | `/api/payments/create` | Create a Razorpay order (test by default) | `{ packId }` | `{ key_id, razorpay_order_id, amount }` | 200, 400, 403, 503 |
| 10 | POST | `/api/payments/verify` | Verify checkout signature and fulfill once | `{ razorpay_order_id, razorpay_payment_id, razorpay_signature }` | `{ ok, alreadyDone, diamonds }` | 200, 400, 404, 503 |
| 11 | POST | `/api/payments/webhook` | Planned: verify Razorpay webhook and reconcile idempotently before live activation | Razorpay-signed event | `{ ok }` | 200, 400 |
| 12 | GET | `/api/admin/reports` | List moderation reports (admin only) | Bearer token | `Report[]` | 200, 401, 403 |
| 13 | GET | `/api/admin/payments` | Review payment records (admin only) | Bearer token | `Payment[]` | 200, 401, 403 |
| 14 | Socket.IO | `queue:join`, `chat:*`, `group:*`, `live:*` | Authenticated real-time matching, chat, community and live-room events | Event-specific payload | Acknowledgements and emitted events | Authenticated event outcomes |

---

## 9. Next Steps

1. Run **azure-project-scaffold** to execute the approved modernization plan.
2. Run **azure-project-integrate** to wire the frontend to live data, smoke-test the backend, and create migrations if the approved data-store strategy changes.
3. Run **azure-debug-plan** → **azure-debug-generate** for local debugging configuration.
4. Run the **azure-deploy** agent when ready; it uses **azure-app-onboard** for architecture, cost estimation, IaC generation, provisioning, and health verification.
5. Before any production/live payment activation, require a separate, explicit human review and approval; deployment alone is not authorization.
