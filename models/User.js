const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const UserSchema = new mongoose.Schema({
  pteroId: {
    type: Number,
    min: 1
  },
  username: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  phone: {
    type: String,
    default: ''
  },
  password: {
    type: String,
    required: true
  },
  githubId: {
    type: String,
    default: null
  },
  authProvider: {
    type: String,
    enum: ['local', 'github'],
    default: 'local'
  },
  firstName: {
    type: String,
    default: ''
  },
  lastName: {
    type: String,
    default: ''
  },
  displayName: {
    type: String,
    default: ''
  },
  role: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user'
  },
  isEmailVerified: {
    type: Boolean,
    default: false
  },
  verificationCode: {
    type: String,
    default: null
  },
  verificationCodeExpires: {
    type: Date,
    default: null
  },
  resetToken: {
    type: String,
    default: null
  },
  resetTokenExpires: {
    type: Date,
    default: null
  },
  lastLogin: {
    type: Date,
    default: null
  },
  // Payment system fields
  coins: {
    type: Number,
    default: 0,
    min: 0
  },
  isAdmin: {
    type: Boolean,
    default: false
  },
  servers: [{
    packageId: mongoose.Schema.Types.ObjectId,
    purchasedAt: Date,
    expiresAt: Date,
    serverId: String
  }],

  createdAt: {
    type: Date,
    default: Date.now
  }
}, { autoIndex: false });

UserSchema.index({ pteroId: 1 }, { unique: true, partialFilterExpression: { pteroId: { $type: 'number', $gt: 0 } } });

// Hash password before saving
UserSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

UserSchema.methods.comparePassword = async function(candidatePassword) {
  const storedHash = String(this.password || '');
  const isLegacyPhpBcrypt = /^\$2y\$\d{2}\$[./A-Za-z0-9]{53}$/.test(storedHash);
  if (storedHash.startsWith('$2y$') && !isLegacyPhpBcrypt) return false;

  const comparisonHash = isLegacyPhpBcrypt ? storedHash.replace(/^\$2y\$/, '$2a$') : storedHash;
  const matches = await bcrypt.compare(String(candidatePassword || ''), comparisonHash);
  if (matches && isLegacyPhpBcrypt) {
    this.password = String(candidatePassword);
  }
  return matches;
};

module.exports = mongoose.model('User', UserSchema);