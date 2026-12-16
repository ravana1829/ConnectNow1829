// Development only: the browser keeps logins separately for 127.0.0.1, localhost:5500 (Live Server) and localhost:5000.
// Always use http://localhost:5000 so one login works everywhere (Google login and screen lock also need this exact address).
(function () {
  var h = location.hostname;
  if ((h === '127.0.0.1' || h === 'localhost') && !(h === 'localhost' && location.port === '5000')) {
    location.replace('http://localhost:5000' + location.pathname.replace(/^\/public(?=\/)/, '') + location.search + location.hash);
  }
})();
