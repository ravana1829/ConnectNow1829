# ConnectNow — changes in this version

## Free model (matches the "100% FREE" showcase)
- Random chat, random video, community chat and live rooms are free. No Diamonds are needed for connections.
- Recharge packs and the payment card were removed from the Wallet.
- Video calls can run up to 1 hour (was 2 minutes).
- Diamonds still exist as a free bonus counter from daily rewards. Gifts still use them. Rename or remove later if you want.

## New screens
- Settings: English / தமிழ் language switch (saved on the device) plus links to the policies.
- Help & Support: FAQ (report, block, video troubleshooting, account deletion, contact).
- Discover: people online right now, with a button to start random chat. It lists people; it does not do direct messaging yet.
- Home tiles and the Me page link to these screens.

## Fixes
- Gender dropdown no longer cuts off "Prefer not to say" on phones.
- Home tile titles and subtitles are on separate lines.
- Free-connection counter is no longer shown as "x free left" (it is now "100% free").

## Backend
- New endpoint: GET /api/discover (login required; hides blocked users and banned accounts).
- Tests updated to the free model. 51 of 51 pass.

## Not included yet
- Google login (needs your own Google OAuth Client ID and secret).
- Direct messages to a specific person from Discover.
- Friends and video counters on the profile.
- Full Tamil translation of every screen (navigation, home tiles, Settings and Help are translated).
- Live Rooms are working, not "coming soon" as in the first showcase image.
