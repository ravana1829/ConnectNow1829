// Where the ConnectNow server is. When you open the site from the server itself (http://localhost:5000 or your Render address) this stays empty.
// If you open the HTML files with VS Code Live Server (port 5500), it automatically talks to http://localhost:5000.
window.CN_SERVER = (location.port === '5000' || !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) ? '' : 'http://localhost:5000';
