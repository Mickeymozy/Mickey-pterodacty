const connectDB = require('../config/database');
const { getDatabaseStatus } = connectDB;

module.exports = async function statusHandler(req, res) {
  await connectDB();
  const database = getDatabaseStatus();
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    success: database.ready,
    status: database.ready ? 'ok' : 'degraded',
    runtime: 'vercel',
    nodeEnv: process.env.NODE_ENV || 'development',
    databaseConfigured: database.configured,
    databaseReady: database.ready,
    databaseState: database.connectionState,
    databaseError: database.lastError
  });
};
