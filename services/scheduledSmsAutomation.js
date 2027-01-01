const User = require('../models/User');
const Transaction = require('../models/Transaction');
const ScheduledSms = require('../models/ScheduledSms');
const { normalizePhone, sendTextMessage } = require('./smsService');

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

async function resolveScheduledRecipients(scheduledSms) {
  const phoneNumbers = [];
  if (scheduledSms.recipientMode === 'all') {
    const users = await User.find().select('_id phone').lean();
    const paymentPhones = await getLatestPaymentPhones(users.map((user) => user._id));
    phoneNumbers.push(...users.map((user) => user.phone || paymentPhones.get(String(user._id))).filter(Boolean));
  } else {
    const emails = scheduledSms.recipients.filter((recipient) => recipient.includes('@'));
    phoneNumbers.push(...scheduledSms.recipients.filter((recipient) => !recipient.includes('@')));
    const users = emails.length
      ? await User.find({ email: { $in: emails } }).select('_id email phone').lean()
      : [];
    const usersByEmail = new Map(users.map((user) => [user.email.toLowerCase(), user]));
    const paymentPhones = await getLatestPaymentPhones(users.filter((user) => !user.phone).map((user) => user._id));
    for (const email of emails) {
      const user = usersByEmail.get(email.toLowerCase());
      const phone = user?.phone || paymentPhones.get(String(user?._id));
      if (phone) phoneNumbers.push(phone);
    }
  }

  return [...new Set(phoneNumbers.map(normalizePhone).filter((phone) => /^255[67]\d{8}$/.test(phone)))];
}

async function sendDueScheduledSms(now = new Date(), batchSize = 20) {
  let processed = 0;
  while (processed < batchSize) {
    const scheduledSms = await ScheduledSms.findOneAndUpdate(
      { status: 'scheduled', scheduledAt: { $lte: now } },
      { $set: { status: 'sending' } },
      { new: true, sort: { scheduledAt: 1 } }
    );
    if (!scheduledSms) break;
    processed += 1;

    try {
      const phoneNumbers = await resolveScheduledRecipients(scheduledSms);
      const result = await sendTextMessage({ phoneNumbers, message: scheduledSms.message });
      scheduledSms.status = result.sent ? 'sent' : 'failed';
      scheduledSms.sentCount = result.count || 0;
      scheduledSms.failureReason = result.sent ? null : result.reason || 'SMS haikutumwa.';
      if (result.sent) scheduledSms.sentAt = new Date();
      await scheduledSms.save();
    } catch (error) {
      scheduledSms.status = 'failed';
      scheduledSms.failureReason = error.message.slice(0, 500);
      await scheduledSms.save().catch(() => {});
      console.error(`Scheduled SMS ${scheduledSms._id} failed:`, error.message);
    }
  }
  return processed;
}

function startScheduledSmsAutomation() {
  if (process.env.SCHEDULED_SMS_ENABLED === 'false' || process.env.VERCEL) return null;
  const intervalMs = Math.max(10_000, Number(process.env.SCHEDULED_SMS_INTERVAL_MS || 15_000));
  const timer = setInterval(() => {
    sendDueScheduledSms().catch((error) => console.error('Scheduled SMS automation failed:', error.message));
  }, intervalMs);
  timer.unref?.();
  sendDueScheduledSms().catch((error) => console.error('Initial scheduled SMS run failed:', error.message));
  return timer;
}

module.exports = { sendDueScheduledSms, startScheduledSmsAutomation };