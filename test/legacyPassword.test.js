const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const User = require('../models/User');

test('accepts a valid legacy PHP bcrypt hash and schedules it for rehash on save', async () => {
  const password = 'OldAccountPassword2027!';
  const bcryptHash = await bcrypt.hash(password, 4);
  const legacyHash = bcryptHash.replace(/^\$2a\$/, '$2y$');
  const user = new User({ username: 'legacy-user', email: 'legacy@example.com', password: legacyHash });

  assert.equal(await user.comparePassword(password), true);
  assert.equal(user.password, password);
  assert.equal(user.isModified('password'), true);
});

test('rejects an incorrect password for a legacy bcrypt hash', async () => {
  const bcryptHash = await bcrypt.hash('correct-password', 4);
  const user = new User({
    username: 'legacy-user',
    email: 'legacy@example.com',
    password: bcryptHash.replace(/^\$2a\$/, '$2y$')
  });

  assert.equal(await user.comparePassword('wrong-password'), false);
  assert.equal(user.password.startsWith('$2y$'), true);
});

test('rejects malformed legacy bcrypt values without throwing', async () => {
  const user = new User({ username: 'legacy-user', email: 'legacy@example.com', password: '$2y$invalid' });
  assert.equal(await user.comparePassword('password'), false);
});