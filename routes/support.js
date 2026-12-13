const express = require('express');
const SupportTicket = require('../models/SupportTicket');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const sendEmail = require('../utils/email');
const { escapeHtml } = sendEmail;

const router = express.Router();

router.get('/mine', requireAuth, async (req, res) => {
  res.json({ success: true, data: await SupportTicket.find({ userId: req.user._id }).sort({ createdAt: -1 }).lean() });
});

router.post('/', requireAuth, async (req, res) => {
  const subject = String(req.body.subject || '').trim();
  const message = String(req.body.message || '').trim();
  if (!subject || !message) return res.status(400).json({ success: false, message: 'Subject na ujumbe vinahitajika.' });
  const categories = ['billing', 'server', 'bot-script', 'account', 'other'];
  const priorities = ['low', 'normal', 'high', 'urgent'];
  const category = categories.includes(req.body.category) ? req.body.category : 'other';
  const priority = priorities.includes(req.body.priority) ? req.body.priority : 'normal';
  const ticket = await new SupportTicket({ userId: req.user._id, subject, message, category, priority }).save();
  res.status(201).json({ success: true, data: ticket });
});

router.get('/admin/all', requireAdmin, async (req, res) => {
  res.json({ success: true, data: await SupportTicket.find().populate('userId', 'username email').sort({ priority: -1, createdAt: -1 }).lean() });
});

router.patch('/admin/:id', requireAdmin, async (req, res) => {
  const ticket = await SupportTicket.findById(req.params.id).populate('userId', 'username email');
  if (!ticket) return res.status(404).json({ success: false, message: 'Ticket haipatikani.' });
  ticket.status = req.body.status === 'resolved' ? 'resolved' : 'open';
  ticket.adminReply = String(req.body.adminReply || '').trim();
  ticket.resolvedAt = ticket.status === 'resolved' ? new Date() : null;
  await ticket.save();
  if (ticket.adminReply && ticket.userId?.email) {
    const safeReply = escapeHtml(ticket.adminReply).replace(/\r?\n/g, '<br>');
    const subject = `Jibu la msaada: ${String(ticket.subject).replace(/[\r\n]+/g, ' ')}`;
    await sendEmail({
      to: ticket.userId.email,
      subject,
      text: `Tumekujibu kuhusu ombi lako la msaada: ${ticket.subject}.\n\n${ticket.adminReply}\n\nNamba ya tiketi: ${ticket._id}`,
      html: `<h1 style="margin:0 0 16px;color:#173638;">Jibu kutoka kwa timu ya msaada</h1><p>Tumepokea ombi lako na tunakufahamisha kuhusu maendeleo yake.</p><div style="padding:16px;border-left:3px solid #0f766e;background:#f2f8f7;">${safeReply}</div><p style="color:#718083;font-size:13px;">Namba ya tiketi: ${escapeHtml(ticket._id)}</p>`
    });
  }
  res.json({ success: true, data: ticket });
});

module.exports = router;