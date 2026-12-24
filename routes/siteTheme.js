const express = require('express');
const router = express.Router();
const SiteTheme = require('../models/SiteTheme');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { writeAuditLog } = require('../utils/auditLog');

const DEFAULT_THEME = { theme: 'christmas', christmasAnimation: true, festiveEnabled: true };
const THEMES = new Set(['classic', 'christmas', 'ocean', 'aurora']);

router.get('/', async (req, res) => {
  try {
    const settings = await SiteTheme.findOne({ key: 'global' }).select('theme christmasAnimation festiveEnabled').lean();
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: settings ? { ...settings, festiveEnabled: settings.festiveEnabled !== false } : DEFAULT_THEME
    });
  } catch (error) {
    console.error('Failed to load site theme:', error.message);
    res.status(500).json({ success: false, message: 'Imeshindikana kupakia theme.' });
  }
});

router.put('/admin', requireAuth, requireAdmin, async (req, res) => {
  const theme = String(req.body.theme || '');
  const christmasAnimation = req.body.christmasAnimation;
  const festiveEnabled = req.body.festiveEnabled;
  if (!THEMES.has(theme) || typeof christmasAnimation !== 'boolean' || typeof festiveEnabled !== 'boolean') {
    return res.status(400).json({ success: false, message: 'Chagua theme na hali sahihi za mapambo.' });
  }

  try {
    const settings = await SiteTheme.findOneAndUpdate(
      { key: 'global' },
      { $set: { theme, christmasAnimation, festiveEnabled, updatedBy: req.user._id } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).select('theme christmasAnimation festiveEnabled').lean();
    await writeAuditLog(req, 'site.theme_updated', { type: 'SiteTheme', id: settings._id }, { theme, christmasAnimation, festiveEnabled });
    res.json({ success: true, message: 'Muonekano wa mfumo umesasishwa.', data: settings });
  } catch (error) {
    console.error('Failed to update site theme:', error.message);
    res.status(500).json({ success: false, message: 'Imeshindikana kuhifadhi theme.' });
  }
});

module.exports = router;