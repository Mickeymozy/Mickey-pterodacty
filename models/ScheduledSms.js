const mongoose = require('mongoose');

const scheduledSmsSchema = new mongoose.Schema({
  message: { type: String, required: true, maxlength: 160 },
  scheduledAt: { type: Date, required: true, index: true },
  recipientMode: { type: String, enum: ['all', 'selected'], required: true },
  recipients: { type: [String], default: [] },
  status: {
    type: String,
    enum: ['scheduled', 'sending', 'sent', 'failed', 'cancelled'],
    default: 'scheduled',
    index: true
  },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  sentCount: { type: Number, default: 0 },
  failureReason: { type: String, default: null },
  sentAt: { type: Date, default: null }
}, { timestamps: true });

scheduledSmsSchema.index({ status: 1, scheduledAt: 1 });

module.exports = mongoose.model('ScheduledSms', scheduledSmsSchema);