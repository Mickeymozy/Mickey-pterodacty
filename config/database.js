const mongoose = require('mongoose');
let connectionPromise = null;
let lastConnectionError = null;

function sanitizeDatabaseError(error) {
  const uri = process.env.MONGODB_URI;
  let message = String(error?.message || error?.name || 'Unknown MongoDB error');
  if (uri) message = message.replaceAll(uri, '[MONGODB_URI_REDACTED]');
  message = message.replace(/(mongodb(?:\+srv)?:\/\/)[^\s@]+@/gi, '$1[credentials-redacted]@');
  return message.slice(0, 240);
}

function getDatabaseStatus() {
  return {
    configured: /^mongodb(?:\+srv)?:\/\//i.test(process.env.MONGODB_URI || ''),
    ready: mongoose.connection.readyState === 1,
    connecting: mongoose.connection.readyState === 2,
    connectionState: mongoose.connection.readyState,
    lastError: lastConnectionError
  };
}

const connectDB = async () => {
  if (!/^mongodb(?:\+srv)?:\/\//i.test(process.env.MONGODB_URI || '')) {
    lastConnectionError = 'MONGODB_URI_MISSING_OR_INVALID';
    console.warn('⚠️ MONGODB_URI is not set or is invalid. Skipping DB connection.');
    return null;
  }

  if (connectionPromise) return connectionPromise;
  if (mongoose.connection.readyState === 1) {
    lastConnectionError = null;
    return mongoose.connection;
  }
  if (mongoose.connection.readyState === 2) {
    try {
      await mongoose.connection.asPromise();
      lastConnectionError = null;
      return mongoose.connection;
    } catch (err) {
      lastConnectionError = sanitizeDatabaseError(err);
      console.error(`❌ MongoDB Error: ${lastConnectionError}`);
      return null;
    }
  }

  connectionPromise = (async () => {
    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000
    });

    console.log(`✅ MongoDB Connected: ${conn.connection.host}`);

    if (process.env.RUN_DB_MIGRATIONS === 'true') {
      try {
        const users = conn.connection.db.collection('users');
        await users.updateMany({ pteroId: { $lte: 0 } }, { $unset: { pteroId: '' } });
        await users.createIndex({ username: 1 }, { unique: true });
        await users.createIndex({ email: 1 }, { unique: true });
        const indexes = await users.listIndexes().toArray();
        const pteroIndex = indexes.find((index) => index.key?.pteroId === 1);
        if (pteroIndex && JSON.stringify(pteroIndex.partialFilterExpression || {}) !== JSON.stringify({ pteroId: { $type: 'number', $gt: 0 } })) {
          await users.dropIndex(pteroIndex.name);
        }
        await users.createIndex({ pteroId: 1 }, { unique: true, partialFilterExpression: { pteroId: { $type: 'number', $gt: 0 } } });
      } catch (indexErr) {
        console.warn('⚠️ Could not migrate Pterodactyl user index:', indexErr.message);
      }

      try {
        await conn.connection.db.collection('transactions').dropIndex('transactionRef_1');
        console.log('✅ Removed legacy transactionRef index from MongoDB');
      } catch (indexErr) {
        if (indexErr?.code !== 26) {
          console.warn('⚠️ Could not remove legacy transaction index:', indexErr.message);
        }
      }
    }

    lastConnectionError = null;
    return conn;
  })();

  try {
    return await connectionPromise;
  } catch (err) {
    lastConnectionError = sanitizeDatabaseError(err);
    console.error(`❌ MongoDB Error: ${lastConnectionError}`);
    return null;
  } finally {
    connectionPromise = null;
  }
};

module.exports = connectDB;
module.exports.getDatabaseStatus = getDatabaseStatus;