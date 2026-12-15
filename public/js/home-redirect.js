// Visitors who are already logged in on this device skip the landing page and go straight to the app.
// The app then checks the saved login with the server; if it has expired it shows the login page.
try { if (localStorage.getItem('cn_token')) location.replace('/app.html'); } catch (e) { /* storage blocked: show the landing page */ }
