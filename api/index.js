let app;
let startupError = null;

try {
  app = require('../server');
} catch (error) {
  startupError = error;
  console.error('MickeyPanel server module failed to load:', error);
}

module.exports = function vercelHandler(req, res, next) {
  if (!app) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).json({
      success: false,
      message: 'Server module failed to start.',
      error: (startupError?.message || 'Unknown startup error'),
      stack: startupError?.stack || null
    });
  }
  return app(req, res, next);
};
