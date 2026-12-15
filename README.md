# ConnectNow — Website + Installable App (PWA)

One project gives you **both**:

- **Website** (`/`) — landing page, About, Privacy, Terms, Community Guidelines (SEO-ready).
- **App** (`/app.html`) — works in any browser and can be **installed like a real app** on Android / iPhone / computer (PWA: it gets an icon, opens full-screen, no browser bar).
- **Admin Panel** (`/admin.html`) — for you, the owner.

> A Play Store / App Store file (APK/AAB/IPA) is **not** built here. When you are ready, the same app can be wrapped with Google's "Trusted Web Activity" or Capacitor. Start with the installable PWA — it costs nothing.

## 1. Run it on your laptop (Windows)

You need **Node.js 22.13 or newer** (Node 24 is fine). No Visual Studio C++ tools needed.

1. Unzip. In VS Code: **File → Open Folder → connectnow**.
2. Open a terminal (**Terminal → New Terminal**) and run:
   ```
   npm ci
   npm start
   ```
3. Open **http://localhost:5000** in Chrome.
   - Website: http://localhost:5000
   - App: http://localhost:5000/app.html
   - Admin: http://localhost:5000/admin.html

The server serves everything (website, app and API) — **you do not need Live Server**. (If you do open the HTML with Live Server on port 5500, it automatically talks to `http://localhost:5000`, so keep `npm start` running.)

A yellow line *"SQLite is an experimental feature"* is normal.

**Admin login (development):** use the `ADMIN_EMAIL` and `ADMIN_PASSWORD` values in your local `.env`. Set a unique strong password before starting the server for the first time. If no password is configured, the server generates one and prints it once. Never publish `.env`.

**Super Admin:** configure `SUPER_ADMIN_EMAIL` and a separate `SUPER_ADMIN_PASSWORD` (12+ characters with letters and numbers) before first startup. The server creates this account once. Sign in at `/super-admin.html`; `/admin.html` stays the normal moderation console. Super Admins can add/remove normal admins and purge application data. Normal admins cannot use those endpoints. Purging retains only the signed-in Super Admin account and resets settings to defaults; it is irreversible.

### Try it with two people
Open the app in a normal window **and** an incognito window, create two Guest accounts (age 18+), and press **Random Chat → Start** in both. They get matched. Video needs camera/microphone permission (works on `localhost`; on the internet it needs HTTPS, which Render gives you).

## 2. Automatic tests

With the server running, open a second terminal: `npm test`.
It checks: signup and login, age self-declaration, rewards and wallet, payment-mode safeguards and webhook idempotency, matching, Block/Report, community group limit, live + gifts, admin controls, bans, account deletion, role boundaries and isolated data purge behavior.
(To reset all data: stop the server and delete `connectnow.db*`.)

## 3. Current operating defaults

You can change supported reward and community limits in **Admin → Rewards & Test Packs**. Chat and video costs are locked to zero; the connection counter never creates a paywall.

| Topic | Rule used |
|---|---|
| Core experience | Random chat, video, community and live rooms are free. No per-connection Diamonds are charged. |
| Free connection counter | Defaults to **1,000** for new accounts; it is not a paywall. Text/video costs are locked to zero. |
| Video duration | Free video sessions default to a **1-hour** limit. |
| Text chat | No time limit. |
| Group chat | "ConnectNow Community", max **50** users, free, last 50 messages saved. |
| Diamonds | **Bought** and **Bonus** diamonds are stored separately; bonus is spent first. Virtual only, no cash value. |
| Optional recharge | Checkout is hidden unless Razorpay **test** credentials are configured. Live credentials and live activation fail closed; a separate authorized review is required before any production-payment work. |
| Daily reward | 7-day streak: 10, 15, 20, 25, 30, 40, 100 bonus 💎; daily bonus cap 150. |
| Referral | Inviter gets 50 bonus 💎 **after** the friend signs up with the code **and** actually starts a chat (max 20 per user) — reduces fake accounts. |
| Ranking | Top Users (points), Streamers (gift points), Gifters; resets every month automatically. |
| Age | **18+ self-declaration only**. This is not identity or age verification; review the safeguarding and legal requirements before a public launch. |
| Brand name | **ConnectNow** (you also mentioned "V Lakhar" — decide, then change the name in `public/*.html`, `manifest.webmanifest`, `app.js`). |
| Points | Points can **not** be withdrawn or converted to money (that needs legal/KYC/fraud work). They only give Level and Ranking. |

## 4. What is included / NOT included (honest list)

**Included and tested:** Guest login (with a unique UID, not IP), email signup/login, profile (name + unique #tag, age, gender, avatar), random text chat, random video (WebRTC), community group chat, public live (host + viewers, comments, gifts), wallet, daily rewards, referral, ranking, community posts, report/block, account deletion, notifications, full admin panel (users, ban/unban, wallet changes with required reason, reports with chat evidence, payments, live stop, pricing, rewards, broadcast, audit log), PWA install, robots.txt/sitemap.xml, Privacy/Terms/Guidelines.

**Not included yet (be aware):**
- **Google Login / Firebase.** Your guide uses Firebase Authentication + Firestore. That needs *your* Firebase project keys, so I built login with email+password and Guest instead (same unique-UID idea), with SQLite as database. Google Login can be added later.
- **Image sharing in chat and Profile Picture upload** — avatars are emoji for now (safer; image uploads need moderation).
- **Ads, Missions/Tasks (besides daily reward), Points withdrawal, fine-grained permissions among normal Admins** (normal Admins share the same role; Super Admin is a separate, higher-privilege role).
- **Razorpay live payments are not enabled.** Optional test checkout requires Razorpay test keys and a webhook secret. Webhook signatures, capture amount/currency, idempotency and full refunds are checked; **partial refunds are not supported**. Live payment launch still needs a separate authorized review and provider/legal/operational checks.
- **Live streaming** uses direct peer-to-peer (good for small audiences — max **8 viewers**). Large audiences need a media server (LiveKit, Agora, etc.).
- **Video on strict mobile networks** may fail without a **TURN server** (set `TURN_URL` etc. in `.env`).
- **Moderation:** there is no automatic nudity/abuse detection. Random video platforms attract abuse — you must actively review reports. Report chat evidence is retained for up to 90 days and expired on application startup. Legal pages are drafts: get them reviewed.
- Data is in SQLite (a single file). **On Render's free plan the disk is erased on every redeploy/restart**, so users and wallets would be lost. For real use, attach a Render **persistent disk** or move to PostgreSQL/Firestore.

## 5. Put it online with Render (after you are happy locally)

1. Upload this folder to GitHub (the `.gitignore` already hides `.env` and the database). **Never upload `.env`.**
2. Render → New → **Web Service** → pick the repo. Build command: `npm install`. Start command: `npm start`. Node version 22 or 24.
3. In Render → Environment, add the values from `.env.example` (`JWT_SECRET` = a new long random text, `ADMIN_EMAIL`, a strong `ADMIN_PASSWORD`, `NODE_ENV=production`, Razorpay keys if you have them).
4. Add a **persistent disk** (see warning above) or you will lose data.
5. Replace `YOUR-DOMAIN` in `public/sitemap.xml` and `public/robots.txt`, then submit the sitemap in Google Search Console. (SEO cannot guarantee a #1 ranking.)
6. Do not buy a domain or paid plan until you decide.

## 6. Folder map

```
connectnow/
├─ server.js        starts website + API + realtime
├─ db.js            database tables          lib.js   wallet, settings, reports helpers
├─ sockets.js       matching, chat, video signaling, group, live
├─ middleware.js    login/role checks
├─ routes/          auth.js, me.js, payments.js, admin.js, super-admin.js
├─ public/super-admin.html  isolated privileged console
├─ tests/            smoke, payment, role-boundary and purge checks
└─ public/
   ├─ index.html (website)  app.html (app)  admin.html  about/privacy/terms/guidelines.html
   ├─ css/style.css   js/config.js, app.js, rt.js, admin.js, site.js
   └─ manifest.webmanifest, sw.js, icons/, robots.txt, sitemap.xml
```

## 7. Security notes
Passwords hashed (bcrypt) · login tokens (JWT) checked on every API and socket · banned/deleted users blocked instantly · server-side validation and rate limits · Content-Security-Policy and Helmet headers · all user text is escaped (no HTML injection) · prices/charges always decided on the server · the email, age and UID of a user are never sent to other users · admin wallet changes require a written reason and are logged · never share `.env`.
