const mongoose = require('mongoose');

const siteThemeSchema = new mongoose.Schema({
  key: { type: String, default: 'global', unique: true },
  theme: { type: String, enum: ['classic', 'christmas', 'ocean', 'aurora'], default: 'christmas' },
  christmasAnimation: { type: Boolean, default: true },
  seasonalEnabled: { type: Boolean, default: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
}, { timestamps: true });

module.exports = mongoose.model('SiteTheme', siteThemeSchema);