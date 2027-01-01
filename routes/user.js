const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const router = express.Router();
const User = require('../models/User');
const ServerPackage = require('../models/ServerPackage');
const Transaction = require('../models/Transaction');
const sendEmail = require('../utils/email');
const { escapeHtml } = sendEmail;
const { normalizePhone, sendTextMessage } = require('../services/smsService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { writeAuditLog } = require('../utils/auditLog');
const AuditLog = require('../models/AuditLog');
const LoginActivity = require('../models/LoginActivity');
const ScheduledSms = require('../models/ScheduledSms');

const { normalizePanelBaseUrl } = require('../utils/panelUrl');
const PTERODACTYL_URL = normalizePanelBaseUrl(process.env.PANEL_URL || process.env.PTERODACTYL_URL);
const PTERODACTYL_APP_API_KEY = process.env.PANEL_API_KEY || process.env.PTERODACTYL_APP_API_KEY;
const appApi = PTERODACTYL_URL && PTERODACTYL_APP_API_KEY
  ? axios.create({
      baseURL: `${PTERODACTYL_URL}/api/application`,
      headers: {
        Authorization: `Bearer ${PTERODACTYL_APP_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      timeout: 10000
    })
  : null;

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function fetchPteroUsers() {
  if (!appApi) return [];
  const results = [];
  let page = 1;
  const perPage = 100;
  const maxPages = 20;

  while (page <= maxPages) {
    const response = await appApi.get(`/users?page=${page}&per_page=${perPage}`);
    const users = response.data?.data || [];
    if (!users.length) break;

    users.forEach((entry) => {
      const attrs = entry?.attributes || {};
      if (attrs.email && emailRegex.test(attrs.email)) {
        results.push({
          id: attrs.id,
          username: attrs.username,
          email: attrs.email,
          firstName: attrs.first_name || '',
          lastName: attrs.last_name || ''
        });
      }
    });

    if (users.length < perPage) break;
    page += 1;
  }

  return results;
}

function generateSyncPassword() {
  return `${crypto.randomBytes(18).toString('base64url')}Aa1!`;
}

router.post('/users/sync', requireAuth, requireAdmin, async (req, res) => {
  if (!appApi) return res.status(503).json({ success: false, message: 'Pterodactyl API is not configured.' });

  const summary = { panelUsers: 0, websiteUsers: 0, linked: 0, createdOnPanel: 0, createdOnWebsite: 0, errors: [] };
  try {
    const [panelUsers, websiteUsers] = await Promise.all([
      fetchPteroUsers(),
      User.find().select('+password username email firstName lastName displayName pteroId role isAdmin').lean()
    ]);
    summary.panelUsers = panelUsers.length;
    summary.websiteUsers = websiteUsers.length;

    const byId = new Map(websiteUsers.filter((user) => user.pteroId).map((user) => [String(user.pteroId), user]));
    const byEmail = new Map(websiteUsers.map((user) => [String(user.email || '').toLowerCase(), user]));
    const linkedWebsiteIds = new Set();

    for (const panelUser of panelUsers) {
      const local = byId.get(String(panelUser.id)) || byEmail.get(String(panelUser.email || '').toLowerCase());
      if (local) {
        const update = {};
        if (Number(local.pteroId) !== Number(panelUser.id)) update.pteroId = Number(panelUser.id);
        if (!local.email && panelUser.email) update.email = panelUser.email.toLowerCase();
        if (Object.keys(update).length) await User.updateOne({ _id: local._id }, { $set: update });
        linkedWebsiteIds.add(String(local._id));
        summary.linked += 1;
        continue;
      }

      try {
        const email = String(panelUser.email).toLowerCase();
        const created = await new User({
          pteroId: Number(panelUser.id),
          username: String(panelUser.username || `paneluser${panelUser.id}`).toLowerCase(),
          email,
          password: generateSyncPassword(),
          firstName: panelUser.firstName || 'Panel',
          lastName: panelUser.lastName || 'User',
          displayName: panelUser.username || email,
          isEmailVerified: true
        }).save();
        linkedWebsiteIds.add(String(created._id));
        summary.createdOnWebsite += 1;
      } catch (error) {
        summary.errors.push(`Panel user ${panelUser.username || panelUser.id}: ${error.message}`);
      }
    }

    for (const local of websiteUsers) {
      if (linkedWebsiteIds.has(String(local._id))) continue;
      const existingPanel = panelUsers.find((panelUser) => String(panelUser.email || '').toLowerCase() === String(local.email || '').toLowerCase());
      if (existingPanel) {
        await User.updateOne({ _id: local._id }, { $set: { pteroId: Number(existingPanel.id) } });
        summary.linked += 1;
        continue;
      }

      try {
        const response = await appApi.post('/users', {
          username: local.username,
          email: local.email,
          first_name: local.firstName || local.displayName || local.username,
          last_name: local.lastName || 'User',
          password: generateSyncPassword(),
          language: 'en'
        });
        const attrs = response.data?.attributes || {};
        await User.updateOne({ _id: local._id }, { $set: { pteroId: Number(attrs.id) } });
        summary.createdOnPanel += 1;
      } catch (error) {
        summary.errors.push(`Website user ${local.username || local.email}: ${error.response?.data?.errors?.[0]?.detail || error.message}`);
      }
    }

    await writeAuditLog(req, 'users.synchronized', null, summary);
    res.json({ success: true, message: 'Users wa panel na website wamesync.', data: summary });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message || 'User sync imeshindikana.', data: summary });
  }
});

// Get user profile and stats
router.get('/profile', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('-password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.json({
      success: true,
      data: {
        id: user._id,
        username: user.username,
        email: user.email,
        phone: user.phone || '',
        displayName: user.displayName,
        coins: user.coins,
        isAdmin: user.isAdmin,
        role: user.role,
        servers: user.servers || [],
        isEmailVerified: user.isEmailVerified,
        createdAt: user.createdAt
      }
    });
  } catch (error) {
    console.error('Error fetching profile:', error);
    res.status(500).json({ success: false, message: 'Error fetching profile' });
  }
});

router.put('/profile/phone', requireAuth, async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    if (!/^255[67]\d{8}$/.test(phone)) {
      return res.status(400).json({ success: false, message: 'Weka namba sahihi ya Tanzania, mfano 07XXXXXXXX.' });
    }

    const user = await User.findByIdAndUpdate(req.user._id, { $set: { phone } }, { new: true, runValidators: true }).select('phone');
    if (!user) return res.status(404).json({ success: false, message: 'Akaunti haijapatikana.' });
    req.user.phone = user.phone;
    res.json({ success: true, message: 'Namba ya simu imehifadhiwa.', data: { phone: user.phone } });
  } catch (error) {
    console.error('Error updating user phone:', error.message);
    res.status(500).json({ success: false, message: 'Imeshindikana kuhifadhi namba ya simu.' });
  }
});

router.get('/security/activity', requireAuth, async (req, res) => {
  const activity = await LoginActivity.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(20).lean();
  res.json({ success: true, data: activity });
});

// Admin: Get all users
router.get('/users', requireAuth, requireAdmin, async (req, res) => {
  try {
    const users = await User.find().select('-password').limit(100);
    res.json({ success: true, data: users });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error fetching users' });
  }
});

router.get('/users/admin/all', requireAuth, requireAdmin, async (req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 }).limit(200);
    res.json({ success: true, data: users });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error fetching users' });
  }
});

router.get('/users/pterodactyl', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (!appApi) {
      return res.status(503).json({ success: false, message: 'PANEL_URL na PANEL_API_KEY hazijawekwa.' });
    }
    const users = await fetchPteroUsers();
    res.json({ success: true, data: users });
  } catch (error) {
    console.error('Error fetching Pterodactyl users:', error.message || error);
    res.status(500).json({ success: false, message: 'Error fetching Pterodactyl users' });
  }
});

// Admin: Get user by ID
router.get('/users/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.json({ success: true, data: user });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error fetching user' });
  }
});

// Admin: Update user coins (IMEREKEBISHWA)
router.put('/users/:id/coins', requireAuth, requireAdmin, async (req, res) => {
  try {
    let { amount, reason } = req.body;
    
    // Hakikisha amount ipo na ni namba halali
    amount = Number(amount);
    if (isNaN(amount) || amount === 0) {
      return res.status(400).json({ success: false, message: 'Weka kiasi halali cha coins (Kisio kisichokuwa 0)' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Kuzuia coins zisiende kuwa hasi (Negative)
    if (user.coins + amount < 0) {
      return res.status(400).json({ 
        success: false, 
        message: `Huwezi kupunguza coins kufikia hasi. Salio la sasa ni coins ${user.coins}` 
      });
    }

    const oldCoins = user.coins;
    user.coins += amount;
    await user.save();

    // Log transaction
    const transaction = new Transaction({
      userId: user._id,
      type: 'admin_adjustment',
      amount: Math.abs(amount),
      currency: 'coins',
      status: 'completed',
      paymentMethod: 'admin',
      description: reason || 'Admin adjustment',
      processedBy: req.user._id,
      completedAt: new Date()
    });
    await transaction.save();
    await writeAuditLog(req, 'user.coins_adjusted', { type: 'User', id: user._id }, {
      amount,
      oldCoins,
      newCoins: user.coins,
      reason: reason || 'Admin adjustment'
    });

    res.json({
      success: true,
      message: `Coins updated: ${oldCoins} → ${user.coins}`,
      data: { coins: user.coins }
    });
  } catch (error) {
    console.error('Error updating coins:', error);
    res.status(500).json({ success: false, message: 'Error updating coins' });
  }
});

router.get('/admin/audit-logs', requireAuth, requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const logs = await AuditLog.find()
      .populate('actor', 'username email')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    res.json({ success: true, data: logs });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error fetching audit logs' });
  }
});

// Admin: Send email using configured SMTP
async function getLatestPaymentPhones(userIds) {
  if (!userIds.length) return new Map();
  const records = await Transaction.aggregate([
    {
      $match: {
        userId: { $in: userIds },
        status: 'completed',
        'metadata.phone': { $type: 'string', $ne: '' }
      }
    },
    { $sort: { completedAt: -1, createdAt: -1 } },
    { $group: { _id: '$userId', phone: { $first: '$metadata.phone' } } }
  ]);
  return new Map(records.map((record) => [String(record._id), record.phone]));
}

router.get('/admin/scheduled-sms', requireAuth, requireAdmin, async (req, res) => {
  try {
    const messages = await ScheduledSms.find()
      .select('message scheduledAt recipientMode recipients status sentCount failureReason sentAt createdAt')
      .sort({ scheduledAt: -1 })
      .limit(50)
      .lean();
    res.json({ success: true, data: messages });
  } catch (error) {
    console.error('Error fetching scheduled SMS:', error.message);
    res.status(500).json({ success: false, message: 'Imeshindikana kupata SMS zilizopangwa.' });
  }
});

router.post('/admin/scheduled-sms', requireAuth, requireAdmin, async (req, res) => {
  const message = String(req.body.message || '').trim();
  const scheduledAt = new Date(req.body.scheduledAt);
  if (!message || message.length > 160) {
    return res.status(400).json({ success: false, message: 'Ujumbe wa SMS uwe kati ya herufi 1 na 160.' });
  }
  if (Number.isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) {
    return res.status(400).json({ success: false, message: 'Chagua tarehe na saa ya baadaye.' });
  }
  if (req.body.pteroAllUsers) {
    return res.status(400).json({ success: false, message: 'Akaunti za Pterodactyl hazina namba za simu za SMS.' });
  }

  const recipientMode = req.body.allUsers ? 'all' : 'selected';
  const recipients = String(req.body.to || '').split(',').map((recipient) => recipient.trim()).filter(Boolean);
  if (recipientMode === 'selected') {
    if (!recipients.length) {
      return res.status(400).json({ success: false, message: 'Chagua wapokeaji wa SMS hii.' });
    }
    const normalizedRecipients = [];
    for (const recipient of recipients) {
      if (emailRegex.test(recipient)) {
        normalizedRecipients.push(recipient.toLowerCase());
        continue;
      }
      const phone = normalizePhone(recipient);
      if (!/^255[67]\d{8}$/.test(phone)) {
        return res.status(400).json({ success: false, message: `Namba au email si sahihi: ${recipient}` });
      }
      normalizedRecipients.push(phone);
    }
    recipients.splice(0, recipients.length, ...new Set(normalizedRecipients));
  }

  try {
    const scheduledSms = await ScheduledSms.create({
      message,
      scheduledAt,
      recipientMode,
      recipients: recipientMode === 'all' ? [] : recipients,
      createdBy: req.user._id
    });
    await writeAuditLog(req, 'sms.scheduled', { type: 'ScheduledSms', id: scheduledSms._id }, {
      scheduledAt,
      recipientMode,
      recipientCount: recipients.length
    });
    res.status(201).json({ success: true, message: 'SMS imepangwa kutumwa.', data: { id: scheduledSms._id } });
  } catch (error) {
    console.error('Error scheduling SMS:', error.message);
    res.status(500).json({ success: false, message: 'Imeshindikana kupanga SMS.' });
  }
});

router.delete('/admin/scheduled-sms/:id', requireAuth, requireAdmin, async (req, res) => {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) {
    return res.status(400).json({ success: false, message: 'Kitambulisho cha ratiba si sahihi.' });
  }
  try {
    const scheduledSms = await ScheduledSms.findOneAndUpdate(
      { _id: req.params.id, status: 'scheduled' },
      { $set: { status: 'cancelled' } },
      { new: true }
    );
    if (!scheduledSms) {
      return res.status(409).json({ success: false, message: 'SMS hii haipo kwenye ratiba au tayari inatumwa.' });
    }
    await writeAuditLog(req, 'sms.cancelled', { type: 'ScheduledSms', id: scheduledSms._id });
    res.json({ success: true, message: 'SMS iliyopangwa imefutwa.' });
  } catch (error) {
    console.error('Error cancelling scheduled SMS:', error.message);
    res.status(500).json({ success: false, message: 'Imeshindikana kufuta SMS iliyopangwa.' });
  }
});

router.post('/admin/send-email', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { to, subject, message, allUsers, pteroAllUsers, bcc } = req.body;
    const channel = String(req.body.channel || 'email').toLowerCase();
    if (!['email', 'sms'].includes(channel)) {
      return res.status(400).json({ success: false, message: 'Channel lazima iwe email au sms.' });
    }
    if (!message || (channel === 'email' && !subject)) {
      return res.status(400).json({ success: false, message: 'Ujumbe unahitajika; email pia inahitaji subject.' });
    }

    const normalizeList = (value) => {
      return String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    };
    const toList = normalizeList(to);
    const bccList = normalizeList(bcc);

    if (channel === 'sms') {
      if (pteroAllUsers) {
        return res.status(400).json({ success: false, message: 'SMS inaweza kutumwa kwa akaunti zenye namba zilizohifadhiwa tu; Pterodactyl haina namba za simu.' });
      }

      const phoneNumbers = [];
      let skippedRecipients = 0;
      if (allUsers) {
        const users = await User.find().select('_id phone').lean();
        const paymentPhones = await getLatestPaymentPhones(users.map((user) => user._id));
        phoneNumbers.push(...users.map((user) => user.phone || paymentPhones.get(String(user._id))).filter(Boolean));
      }

      const recipientEmails = [];
      for (const recipient of [...toList, ...bccList]) {
        if (emailRegex.test(recipient)) {
          recipientEmails.push(recipient.toLowerCase());
          continue;
        }
        const phone = normalizePhone(recipient);
        if (!/^255[67]\d{8}$/.test(phone)) {
          return res.status(400).json({ success: false, message: `Namba au email si sahihi: ${recipient}` });
        }
        phoneNumbers.push(phone);
      }

      if (recipientEmails.length) {
        const users = await User.find({ email: { $in: [...new Set(recipientEmails)] } }).select('email phone').lean();
        const usersByEmail = new Map(users.map((user) => [user.email.toLowerCase(), user]));
        const paymentPhones = await getLatestPaymentPhones(users.filter((user) => !user.phone).map((user) => user._id));
        for (const email of recipientEmails) {
          const user = usersByEmail.get(email);
          const phone = user?.phone || paymentPhones.get(String(user?._id));
          if (phone) phoneNumbers.push(phone);
          else skippedRecipients += 1;
        }
      }

      const smsResult = await sendTextMessage({ phoneNumbers, message });
      if (!smsResult.sent) {
        const statusCode = smsResult.skipped && smsResult.reason?.includes('TAPSA_API_KEY') ? 503 : 400;
        return res.status(statusCode).json({ success: false, message: smsResult.reason || 'SMS haikutumwa.' });
      }
      return res.json({
        success: true,
        message: `SMS imetumwa kwa namba ${smsResult.count}.${skippedRecipients ? ` Watumiaji ${skippedRecipients} hawana namba iliyohifadhiwa.` : ''}`,
        data: { sentCount: smsResult.count, skippedRecipients }
      });
    }

    const recipients = [];

    if (allUsers) {
      const all = await User.find({ email: { $exists: true, $ne: '' } }).select('email');
      all.forEach((user) => {
        if (user.email && emailRegex.test(user.email)) {
          recipients.push(user.email);
        }
      });
    }

    if (pteroAllUsers) {
      if (!appApi) {
        return res.status(503).json({ success: false, message: 'Pterodactyl API is not configured.' });
      }
      const panelUsers = await fetchPteroUsers();
      panelUsers.forEach((user) => {
        if (user.email && emailRegex.test(user.email)) {
          recipients.push(user.email);
        }
      });
    }

    for (const email of toList) {
      if (!emailRegex.test(email)) {
        return res.status(400).json({ success: false, message: `Invalid recipient email: ${email}` });
      }
      recipients.push(email);
    }

    if (!recipients.length) {
      return res.status(400).json({ success: false, message: 'No recipient email address was provided.' });
    }

    const sendOptions = {
      to: Array.from(new Set(recipients)).join(', '),
      subject,
      html: `<div>${escapeHtml(message).replace(/\r?\n/g, '<br/>')}</div>`,
      text: String(message)
    };

    if (bccList.length) {
      const invalidBcc = bccList.find((email) => !emailRegex.test(email));
      if (invalidBcc) {
        return res.status(400).json({ success: false, message: `Invalid BCC email: ${invalidBcc}` });
      }
      sendOptions.bcc = Array.from(new Set(bccList)).join(', ');
    }

    const sent = await sendEmail({ ...sendOptions, throwOnError: true });
    if (!sent) {
      return res.status(500).json({ success: false, message: 'Email could not be sent. Check SMTP configuration.' });
    }

    res.json({ success: true, message: 'Email sent successfully.' });
  } catch (error) {
    console.error('Error sending admin email:', error);
    res.status(500).json({ success: false, message: error.message || 'Email or SMS delivery failed.' });
  }
});

// Admin: Delete user
router.delete('/users/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.json({ success: true, message: 'User deleted' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error deleting user' });
  }
});

// Admin: Dashboard statistics
router.get('/admin/stats', requireAuth, requireAdmin, async (req, res) => {
  try {
    const totalUsers = await User.countDocuments();
    const totalAdmins = await User.countDocuments({ $or: [{ role: 'admin' }, { isAdmin: true }] });
    const totalTransactions = await Transaction.countDocuments();
    const totalPackages = await ServerPackage.countDocuments();
    const activePackages = await ServerPackage.countDocuments({ isActive: true });

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const externalPaymentMatch = {
      status: 'completed',
      paymentProvider: { $in: ['palmpesa', 'zenopay', 'admin'] },
      type: { $ne: 'admin_adjustment' }
    };
    const revenueReport = await Transaction.aggregate([
      { $match: externalPaymentMatch },
      {
        $facet: {
          packageRevenue: [
            { $match: { type: 'purchase', packageId: { $exists: true } } },
            { $group: { _id: null, total: { $sum: { $ifNull: ['$metadata.amountTzs', '$amount'] } } } }
          ],
          monthlyRevenue: [
            { $match: { $expr: { $gte: [{ $ifNull: ['$completedAt', '$createdAt'] }, monthStart] } } },
            {
              $group: {
                _id: null,
                total: {
                  $sum: {
                    $cond: [
                      { $eq: ['$metadata.type', 'topup'] },
                      { $ifNull: ['$metadata.amountTzs', 0] },
                      { $ifNull: ['$metadata.amountTzs', '$amount'] }
                    ]
                  }
                }
              }
            }
          ],
          coinTopups: [
            { $match: { 'metadata.type': 'topup' } },
            {
              $group: {
                _id: null,
                coins: { $sum: { $ifNull: ['$metadata.coinsAmount', '$amount'] } },
                revenueTzs: { $sum: { $ifNull: ['$metadata.amountTzs', 0] } }
              }
            }
          ]
        }
      }
    ]);

    const report = revenueReport[0] || {};
    const packageRevenueTzs = report.packageRevenue?.[0]?.total || 0;
    const monthlyRevenueTzs = report.monthlyRevenue?.[0]?.total || 0;
    const coinTopups = report.coinTopups?.[0] || {};
    const emailConfig = sendEmail.resolveEmailConfig(process.env);
    const smtpConfigured = Boolean(
      (emailConfig.resendApiKey && emailConfig.resendFrom)
      || emailConfig.smtpUrl
      || (emailConfig.smtpHost && emailConfig.smtpUser && emailConfig.smtpPass)
    );

    res.json({
      success: true,
      data: {
        totalUsers,
        totalAdmins,
        totalCoinsDistributed: coinTopups.coins || 0,
        totalTransactions,
        totalPackages,
        activePackages,
        packageRevenueTzs,
        totalRevenueFromCoinsTzs: coinTopups.revenueTzs || 0,
        monthlyRevenueTzs,
        smtpConfigured
      }
    });
  } catch (error) {
    console.error('Error fetching admin stats:', error);
    res.status(500).json({ success: false, message: 'Error fetching stats' });
  }
});

module.exports = router;
