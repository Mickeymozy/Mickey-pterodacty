const mongoose = require('mongoose');

module.exports = function statusHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    success: true,
    status: 'ok',
    runtime: 'vercel',
    nodeEnv: process.env.NODE_ENV || 'development',
    databaseConfigured: /^mongodb(?:\+srv)?:\/\//i.test(process.env.MONGODB_URI || ''),
    databaseReady: mongoose.connection.readyState === 1
  });
};
