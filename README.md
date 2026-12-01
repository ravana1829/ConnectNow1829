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
   npm install
   npm start
   ```
3. Open **http://localhost:5000** in Chrome.
   - Website: http://localhost:5000
   - App: http://localhost:5000/app.html
   - Admin: http://localhost:5000/admin.html

The server serves everything (website, app and API) — **you do not need Live Server**. (If you do open the HTML with Live Server on port 5500, it automatically talks to `http://localhost:5000`, so keep `npm start` running.)

A yellow line *"SQLite is an experimental feature"* is normal.

**Admin login (development):** `admin@connectnow.test` / `Admin@12345` — set in `.env`. **Change it before going live.**

### Try it with two people
Open the app in a normal window **and** an incognito window, create two Guest accounts (age 18+), and press **Random Chat → Start** in both. They get matched. Video needs camera/microphone permission (works on `localhost`; on the internet it needs HTTPS, which Render gives you).

## 2. Automatic tests

With the server running, open a second terminal: `npm test` → expect **`51 passed, 0 failed`**.
It checks: 18+ rules, login, rewards, wallet, free/paid connections, matching, Block/Report, community group limit, live + gifts, admin controls, bans, account deletion.
(To reset all data: stop the server and delete `connectnow.db*`.)

## 3. Decisions I made for you (please confirm or change)

Your guide said to **decide these before coding**. I chose the simplest consistent rules. You can change the numbers in **Admin → Pricing & Rewards** without coding.

| Topic | Rule used |
|---|---|
| Free connections | First **10 connections** (text *or* video, shared counter) are free. Counter starts at 10 and drops with each new connection. |
| After free | Text chat **5 💎 per connection**; Video **20 💎 per call**. (I did *not* use "2 free minutes then 5 💎/min" — it conflicts with the 10-free rule. Tell me if you prefer per-minute billing.) |
| Free video length | Each **free** video call ends after **2 minutes**. Paid calls have no limit. No camera on/off toggle (as you said). |
| Text chat | No time limit. |
| Group chat | "ConnectNow Community", max **50** users, free, last 50 messages saved. |
| Diamonds | **Bought** and **Bonus** diamonds are stored separately; bonus is spent first. Virtual only, no cash value. |
| Recharge packs | ₹30→100, ₹100 Silver→1,000, ₹200 Gold→2,500, ₹500 Platinum→5,000. |
| Daily reward | 7-day streak: 10, 15, 20, 25, 30, 40, 100 bonus 💎; daily bonus cap 150. |
| Referral | Inviter gets 50 bonus 💎 **after** the friend signs up with the code **and** actually starts a chat (max 20 per user) — reduces fake accounts. |
| Ranking | Top Users (points), Streamers (gift points), Gifters; resets every month automatically. |
| Age | **18+ only** (age + confirmation required, even for guests). Safer for random video. |
| Brand name | **ConnectNow** (you also mentioned "V Lakhar" — decide, then change the name in `public/*.html`, `manifest.webmanifest`, `app.js`). |
| Points | Points can **not** be withdrawn or converted to money (that needs legal/KYC/fraud work). They only give Level and Ranking. |

## 4. What is included / NOT included (honest list)

**Included and tested:** Guest login (with a unique UID, not IP), email signup/login, profile (name + unique #tag, age, gender, avatar), random text chat, random video (WebRTC), community group chat, public live (host + viewers, comments, gifts), wallet, daily rewards, referral, ranking, community posts, report/block, account deletion, notifications, full admin panel (users, ban/unban, wallet changes with required reason, reports with chat evidence, payments, live stop, pricing, rewards, broadcast, audit log), PWA install, robots.txt/sitemap.xml, Privacy/Terms/Guidelines.

**Not included yet (be aware):**
- **Google Login / Firebase.** Your guide uses Firebase Authentication + Firestore. That needs *your* Firebase project keys, so I built login with email+password and Guest instead (same unique-UID idea), with SQLite as database. Google Login can be added later.
- **Image sharing in chat and Profile Picture upload** — avatars are emoji for now (safer; image uploads need moderation).
- **Ads, Missions/Tasks (besides daily reward), Points withdrawal, Admin "permission levels"** (all admins have full access).
- **Razorpay** is written following Razorpay's documented flow but could not be tested against Razorpay here — test with *your own test keys* (put them in `.env`). Without keys, recharge shows "not set up" — nothing is faked. Add a Razorpay **webhook** before real launch.
- **Live streaming** uses direct peer-to-peer (good for small audiences — max **8 viewers**). Large audiences need a media server (LiveKit, Agora, etc.).
- **Video on strict mobile networks** may fail without a **TURN server** (set `TURN_URL` etc. in `.env`).
- **Moderation:** there is no automatic nudity/abuse detection. Random video platforms attract abuse — you must actively review reports. Consider adding a moderation service before large launch. Legal pages are drafts: get them reviewed.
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
├─ routes/          auth.js, me.js, payments.js, admin.js
├─ tests/smoke-test.js
└─ public/
   ├─ index.html (website)  app.html (app)  admin.html  about/privacy/terms/guidelines.html
   ├─ css/style.css   js/config.js, app.js, rt.js, admin.js, site.js
   └─ manifest.webmanifest, sw.js, icons/, robots.txt, sitemap.xml
```

## 7. Security notes
Passwords hashed (bcrypt) · login tokens (JWT) checked on every API and socket · banned/deleted users blocked instantly · server-side validation and rate limits · Content-Security-Policy and Helmet headers · all user text is escaped (no HTML injection) · prices/charges always decided on the server · the email, age and UID of a user are never sent to other users · admin wallet changes require a written reason and are logged · never share `.env`.
