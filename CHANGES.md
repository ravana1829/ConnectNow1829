# ConnectNow — modernization notes

## Experience
- Added an original premium-dark community experience with an adaptive navigation rail, discovery, one-to-one chat/video, party rooms, live rooms, moments, wallet and support.
- Added a personalized home hub, loading/retry states, accessible navigation feedback and responsive empty states.
- Updated the public website, app onboarding, wallet, and admin copy to match the current free core experience.
- Added an optional recharge panel only when Razorpay test credentials are configured. Live payments remain blocked.

## Administration
- Added a separate `/super-admin.html` console bootstrapped from `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD`.
- Super Admins can add and remove normal Admin accounts and irreversibly purge application data while retaining the signed-in Super Admin and restoring default settings.
- `/admin.html` remains the normal Admin console; server-side role checks prevent normal Admins from reaching Super Admin routes, and Super Admins are excluded from normal Admin controls.
- Added isolated database-purge tests and role-boundary checks. The purge test uses an in-memory SQLite fixture and does not erase the running application's data.

## Safety and data handling
- Made the 18+ checkbox explicitly describe itself as self-declaration, not age verification.
- Account deletion clears profile identity, hides posts, removes group messages and block relationships, and clears report evidence.
- Report chat evidence is retained for up to 90 days and expired during application startup.
- Updated Privacy and Terms text to describe retention and payment limitations.

## Payments
- Only Razorpay test credentials are accepted by the current application.
- Webhook signatures, capture amount/currency, duplicate events, retries, and full-refund handling are validated.
- Partial refunds are not supported. Live payment activation needs separate authorized human review and remains disabled.

## Validation
- `npm test` includes the application smoke tests and payment-event regression tests.
- The project still requires Node.js 22.13+ and durable, single-instance SQLite hosting with backups.

## Remaining work before public launch
- Age confirmation is self-declared; it does not verify a person's age.
- Review legal/policy text, moderation operations, data-retention requirements, and payment/refund procedures with qualified people.
- Set up Razorpay test credentials and a webhook secret to exercise test checkout. Do not configure live credentials.
- Full Tamil translation and automatic abuse/nudity moderation are not included.
