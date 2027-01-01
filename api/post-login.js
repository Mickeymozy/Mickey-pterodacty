module.exports = function postLoginFallback(req, res) {
  res.statusCode = 303;
  res.setHeader('Location', '/login.html?error=1');
  res.setHeader('Cache-Control', 'no-store');
  res.end();
};
