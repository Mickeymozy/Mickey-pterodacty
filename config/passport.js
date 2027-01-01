const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const mongoose = require('mongoose');
const User = require('../models/User');
const { isAdminUser } = require('../middleware/auth');

module.exports = function(passport) {
  // Serialize user
  passport.serializeUser((user, done) => {
    done(null, user._id);
  });

  // Deserialize user
  passport.deserializeUser(async (id, done) => {
    try {
      const user = await User.findById(id);
      done(null, user || false);
    } catch (err) {
      console.warn('Session user could not be restored:', err.message);
      done(null, false);
    }
  });

  // Local Strategy
  passport.use(new LocalStrategy(
    { usernameField: 'username' },
    async (username, password, done) => {
      try {
        if (mongoose.connection.readyState !== 1) {
          return done(null, false, { message: '❌ Huduma ya database haijapatikana kwa sasa. Jaribu tena baada ya muda.' });
        }

        // Find user by username or email
        const loginIdentifier = String(username || '').trim().toLowerCase();
        const user = await User.findOne({
          $or: [
            { username: loginIdentifier },
            { email: loginIdentifier }
          ]
        });

        if (!user) {
          return done(null, false, { 
            message: '❌ Username au email haipatikani.' 
          });
        }

        // Check password
        const isValid = await user.comparePassword(password);
        if (!isValid) {
          return done(null, false, { 
            message: '❌ Password sio sahihi.' 
          });
        }

        // Update last login and admin status
        user.lastLogin = new Date();
        if (isAdminUser(user) && user.role !== 'admin') {
          user.role = 'admin';
          user.isAdmin = true;
        } else if (!isAdminUser(user) && user.role === 'admin') {
          user.role = 'user';
          user.isAdmin = false;
        }
        await user.save();

        return done(null, user);
      } catch (err) {
        const errorType = String(err?.name || 'Error');
        const errorCode = err?.code ? `:${err.code}` : '';
        console.error(`❌ Local login strategy failed: ${errorType}${errorCode}`);
        if (/mongo|mongoose|network|timeout/i.test(errorType)) {
          return done(null, false, { message: '❌ Database haipatikani kwa sasa. Jaribu tena baada ya muda.' });
        }
        return done(null, false, { message: '❌ Login haikukamilika. Jaribu tena.' });
      }
    }
  ));
};