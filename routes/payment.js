/**
 * Payment & Checkout Routes
 */

const express = require('express');
const router = express.Router();
const palmPesaService = require('../services/palmPesaService');
const ServerPackage = require('../models/ServerPackage');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const EggAvailability = require('../models/EggAvailability');
const { createServerFromPackage } = require('../utils/serverHelper');
const sendEmail = require('../utils/email');
const axios = require('axios');
const { writeAuditLog } = require('../utils/auditLog');
const { normalizePhone, sendPaymentConfirmation } = require('../services/smsService');
const { shouldSendPaymentSms } = require('../utils/paymentHelper');
const ExternalPayment = require('../models/ExternalPayment');
const { getActiveApiKeyConfig } = require('../utils/paymentCredentials');
const { normalizePanelBaseUrl } = require('../utils/panelUrl');
const PTERODACTYL_URL = normalizePanelBaseUrl(process.env.PANEL_URL || process.env.PTERODACTYL_URL);
const PTERODACTYL_APP_API_KEY = process.env.PANEL_API_KEY || process.env.PTERODACTYL_APP_API_KEY;
const appApi = PTERODACTYL_URL && PTERODACTYL_APP_API_KEY ? axios.create({ baseURL: `${PTERODACTYL_URL}/api/application`, headers: { Authorization: `Bearer ${PTERODACTYL_APP_API_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' }, timeout: 10000 }) : null;
const { requireAdmin, ADMIN_EMAILS } = require('../middleware/auth');
const { escapeHtml } = sendEmail;

const authenticate = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }
  next();
};

async function notifyUserAboutPayment(user, transaction, packageDoc, serverData) {
  if (!user?.email) return;

  const serverName = serverData?.server?.name || serverData?.server?.identifier || 'server';
  const panelUrl = process.env.PTERODACTYL_URL || 'N/A';
  const accessDetails = serverData?.access || {};
  const safeDownloadUrl = /^https?:\/\//i.test(accessDetails.downloadUrl || '') ? escapeHtml(accessDetails.downloadUrl) : '';
  const emailBody = `
    <h1 style="margin:0 0 16px;color:#173638;font-size:24px;">Malipo yamekamilika</h1>
    <p>Asante kwa malipo yako. Huduma uliyoomba imeandaliwa na iko tayari kutumia.</p>
    <p><strong>Kifurushi:</strong> ${escapeHtml(packageDoc?.name || 'Salio')}</p>
    <p><strong>Jina la server:</strong> ${escapeHtml(serverName)}</p>
    <p><strong>Paneli:</strong> ${escapeHtml(panelUrl)}</p>
    <p><strong>Jina la mtumiaji:</strong> ${escapeHtml(accessDetails.username || user.username || 'Haijabainishwa')}</p>
    <p><strong>Anwani ya barua pepe:</strong> ${escapeHtml(accessDetails.email || user.email || 'Haijabainishwa')}</p>
    ${safeDownloadUrl ? `<p><a href="${safeDownloadUrl}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#0f766e;color:#fff;font-weight:700;text-decoration:none;">Pakua faili</a></p><p>Kiungo cha kupakua kitaisha baada ya saa 24.</p>` : ''}
    <p>Kwa usalama, nenosiri halijatumwa kwa barua pepe. Tumia nenosiri lako la paneli, au weka upya kupitia paneli ikiwa umeisahau.</p>
    <p>Unaweza kuingia kwenye dashibodi yako ili kuona maelezo ya huduma.</p>
  `;

  await sendEmail({
    to: user.email,
    subject: 'Malipo yamekamilika na huduma yako iko tayari',
    html: emailBody,
    text: `Malipo yako yamekamilika. Server ${serverName} imeandaliwa. Tazama maelezo yake kwenye dashibodi yako. Nenosiri halijatumwa kwa barua pepe kwa usalama.`
  }).catch((error) => {
    console.error('Payment notification email failed:', error.message);
  });
}

async function notifyAdminAboutPendingPayment(user, transaction, packageDoc, requestType = 'payment request') {
  const adminRecipients = ADMIN_EMAILS.filter(Boolean);
  if (!adminRecipients.length || !user?.email) return;

  const safeRequestType = escapeHtml(requestType);
  const subject = `Ombi jipya linahitaji idhini: ${String(requestType).replace(/[\r\n]+/g, ' ')}`;
  const html = `
    <h1 style="margin:0 0 16px;color:#173638;font-size:24px;">Ombi jipya linahitaji ukaguzi</h1>
    <p>${safeRequestType} limepokelewa na linahitaji kuidhinishwa na msimamizi.</p>
    <p><strong>Mtumiaji:</strong> ${escapeHtml(user.username || user.email)}</p>
    <p><strong>Anwani ya barua pepe:</strong> ${escapeHtml(user.email)}</p>
    <p><strong>Namba ya muamala:</strong> ${escapeHtml(transaction?._id || 'Haijabainishwa')}</p>
    <p><strong>Kifurushi:</strong> ${escapeHtml(packageDoc?.name || 'Haijabainishwa')}</p>
    <p>Tafadhali kagua ombi hili kupitia dashibodi ya usimamizi.</p>
  `;

  await sendEmail({
    to: adminRecipients,
    subject,
    html,
    text: `Ombi jipya (${requestType}) kutoka ${user.email} linasubiri ukaguzi na idhini ya msimamizi.`
  });
}

async function notifyUserAboutPendingPayment(user, transaction, packageDoc, requestType = 'payment request') {
  if (!user?.email) return;

  await sendEmail({
    to: user.email,
    subject: 'Tumepokea ombi lako la malipo',
    html: `<h1 style="margin:0 0 16px;color:#173638;font-size:24px;">Tumepokea ombi lako</h1><p>Ombi lako la ${escapeHtml(requestType)} limepokelewa na linasubiri ukaguzi wa timu yetu.</p><p>Tutakutumia taarifa mara tu ukaguzi utakapokamilika.</p><p><strong>Namba ya muamala:</strong> ${escapeHtml(transaction?._id || 'Haijabainishwa')}</p><p><strong>Kifurushi:</strong> ${escapeHtml(packageDoc?.name || 'Haijabainishwa')}</p>`,
    text: `Tumepokea ombi lako la ${requestType}. Linasubiri ukaguzi wa timu yetu. Namba ya muamala: ${transaction?._id || 'Haijabainishwa'}.`
  });
}

async function notifyUserBySmsAfterPayment(user, transaction, productName, serviceType = 'service') {
  if (!shouldSendPaymentSms(transaction)) {
    return { sent: false, status: 'skipped', reason: 'Wallet coin deductions do not send payment SMS.' };
  }

  try {
    const suppliedPhone = normalizePhone(transaction.metadata?.phone);
    if (!user.phone && /^255[67]\d{8}$/.test(suppliedPhone)) {
      user.phone = suppliedPhone;
      await user.save().catch(() => {});
    }

    const smsResult = await sendPaymentConfirmation({
      phone: transaction.metadata?.phone || user.phone,
      amount: transaction.metadata?.amountTzs ?? transaction.amount,
      currency: transaction.metadata?.amountTzs != null ? 'TZS' : transaction.currency,
      transactionId: transaction._id,
      product: productName,
      serviceType
    });

    const status = smsResult.sent ? 'sent' : smsResult.skipped ? 'skipped' : 'failed';
    transaction.metadata = {
      ...(transaction.metadata || {}),
      confirmationSmsSent: Boolean(smsResult.sent),
      confirmationSmsStatus: status,
      confirmationSmsPhone: smsResult.phone || null,
      confirmationSmsMessageId: smsResult.messageId || null,
      confirmationSmsDeliveryStatus: smsResult.sent ? (smsResult.messageId ? 'pending' : 'untracked') : status,
      confirmationSmsReason: smsResult.reason || null
    };
    await transaction.save();

    if (!smsResult.sent && !smsResult.skipped) {
      console.warn('Payment confirmation SMS was not sent:', smsResult.reason || 'Unknown error');
    }
    return { sent: Boolean(smsResult.sent), status, reason: smsResult.reason || null };
  } catch (error) {
    console.error('Payment confirmation SMS failed:', error.message);
    transaction.metadata = {
      ...(transaction.metadata || {}),
      confirmationSmsSent: false,
      confirmationSmsStatus: 'failed',
      confirmationSmsReason: error.message
    };
    await transaction.save().catch(() => {});
    return { sent: false, status: 'failed', reason: error.message };
  }
}

function getPaymentDeliveryDetails(transaction) {
  const isBotScript = transaction.metadata?.kind === 'bot-script';
  const smsSent = transaction.metadata?.confirmationSmsSent === true;
  const scriptId = transaction.metadata?.botScriptId;

  return {
    smsConfirmation: {
      sent: smsSent,
      status: transaction.metadata?.confirmationSmsStatus || (smsSent ? 'sent' : 'unknown'),
      deliveryStatus: transaction.metadata?.confirmationSmsDeliveryStatus || 'unknown',
      reason: transaction.metadata?.confirmationSmsReason || null
    },
    productName: isBotScript ? transaction.metadata?.title || 'Bot Script' : null,
    amountTzs: isBotScript ? Number(transaction.metadata?.priceTzs ?? transaction.amount) : null,
    downloadUrl: isBotScript && scriptId
      ? `/api/bot-scripts/${encodeURIComponent(String(scriptId))}/download`
      : null
  };
}

async function notifyExternalPaymentBySms(payment) {
  const claimed = await ExternalPayment.findOneAndUpdate(
    { _id: payment._id, confirmationSmsAttemptedAt: { $exists: false } },
    { $set: { confirmationSmsAttemptedAt: new Date(), confirmationSmsStatus: 'sending' } },
    { new: true }
  );
  if (!claimed) return;

  try {
    const result = await sendPaymentConfirmation({
      phone: claimed.customerPhone,
      amount: claimed.amount,
      transactionId: claimed.merchantOrderId,
      product: claimed.description
    });
    claimed.confirmationSmsStatus = result.sent ? 'sent' : result.skipped ? 'skipped' : 'failed';
    claimed.confirmationSmsReason = result.reason || null;
    claimed.confirmationSmsMessageId = result.messageId || null;
    claimed.confirmationSmsDeliveryStatus = result.sent ? (result.messageId ? 'pending' : 'untracked') : claimed.confirmationSmsStatus;
    if (result.sent) claimed.confirmationSmsSentAt = new Date();
    await claimed.save();
  } catch (error) {
    console.error('External payment confirmation SMS failed:', error.message);
    await ExternalPayment.findByIdAndUpdate(claimed._id, {
      $set: { confirmationSmsStatus: 'failed', confirmationSmsReason: error.message }
    }).catch(() => {});
  }
}

async function fulfillSuccessfulTransaction(transactionId) {
  const transaction = await Transaction.findOneAndUpdate(
    { _id: transactionId, status: 'pending' },
    { $set: { status: 'processing' } },
    { new: true }
  ).populate('packageId');

  if (!transaction) {
    const existing = await Transaction.findById(transactionId).populate('packageId');
    if (!existing) throw new Error('Transaction not found');
    return { transaction: existing, alreadyProcessed: true, userCoins: null };
  }

  try {
    const user = await User.findById(transaction.userId);
    if (!user) throw new Error('User not found');

    const isTopup = transaction.metadata?.type === 'topup';
    const isGeneric = transaction.type === 'generic' || transaction.metadata?.type === 'generic';
    const isBotScript = transaction.metadata?.kind === 'bot-script';
    let userCoins = Number(user.coins || 0);
    let serverData = null;

    if (isTopup) {
      const coinsToAdd = Number(transaction.metadata?.coinsAmount ?? transaction.amount ?? 0);
      const updatedUser = await User.findByIdAndUpdate(
        user._id,
        { $inc: { coins: coinsToAdd } },
        { new: true }
      );
      userCoins = Number(updatedUser?.coins || 0);
      await notifyUserAboutPayment(updatedUser || user, transaction, { name: 'Coins Top-up' }, null);
      await notifyUserBySmsAfterPayment(updatedUser || user, transaction, 'Coins top-up', 'topup');
    } else if (isBotScript) {
      await notifyUserAboutPayment(user, transaction, { name: transaction.metadata?.title || 'Bot Script' }, {
        access: { downloadUrl: transaction.metadata?.downloadUrl }
      });
      await notifyUserBySmsAfterPayment(user, transaction, transaction.metadata?.title || 'Bot Script', 'bot-script');
    } else if (!isGeneric && transaction.packageId) {
      const serverName = transaction.metadata?.serverName || `${transaction.packageId.name}-${Date.now()}`;
      serverData = await createServerFromPackage(user, transaction.packageId._id, serverName, {
        sendEmail: false,
        eggId: transaction.metadata?.eggId,
        dockerImage: transaction.metadata?.dockerImage,
        startupFile: transaction.metadata?.startupFile,
        startupCommand: transaction.metadata?.startupCommand,
        botRepoUrl: transaction.metadata?.botRepoUrl
      });
      transaction.serverId = serverData?.server?.identifier || serverData?.server?.id;
      if (!user.servers) user.servers = [];
      const { calculateExpirationDate } = require('../utils/paymentHelper');
      user.servers.push({
        packageId: transaction.packageId._id,
        serverId: transaction.serverId,
        purchasedAt: new Date(),
        expiresAt: calculateExpirationDate(transaction.packageId.pricing?.billingCycle || transaction.packageId.billingCycle)
      });
      await user.save();
      await notifyUserAboutPayment(user, transaction, transaction.packageId, serverData);
      await notifyUserBySmsAfterPayment(user, transaction, transaction.packageId?.name || 'Server', 'server-package');
    } else {
      await notifyUserAboutPayment(user, transaction, { name: transaction.description }, null);
      await notifyUserBySmsAfterPayment(user, transaction, transaction.description || 'Payment');
    }

    transaction.status = 'completed';
    transaction.completedAt = new Date();
    if (isBotScript) transaction.purchaseKey = undefined;
    transaction.notes = transaction.notes || 'Payment fulfilled successfully.';
    await transaction.save();
    return { transaction, alreadyProcessed: false, userCoins, serverData };
  } catch (error) {
    transaction.status = 'failed';
    if (transaction.metadata?.kind === 'bot-script') transaction.purchaseKey = undefined;
    transaction.notes = `Payment received but fulfillment failed: ${error.message}`;
    await transaction.save();
    throw error;
  }
}

/**
 * Initialize payment for a package purchase
 */
router.post('/checkout', authenticate, async (req, res) => {
  try {
    const { packageId, paymentMethod, serverName, phone, proofText, eggId, dockerImage, startupFile, startupCommand, botRepoUrl } = req.body;
    const userId = req.user._id;
    const normalizedPaymentMethod = String(paymentMethod || '').toLowerCase();
    const useWalletPayment = normalizedPaymentMethod === 'wallet' || normalizedPaymentMethod === 'coins';
    const usePalmPesaPayment = normalizedPaymentMethod === 'palmpesa';

    if (normalizedPaymentMethod === 'manual') {
      return res.status(400).json({ success: false, message: 'Manual payment option has been removed. Use PalmPesa or Coins (wallet) instead.' });
    }

    if (!packageId) {
      return res.status(400).json({ success: false, message: 'Package ID required' });
    }

    const pkg = await ServerPackage.findById(packageId);
    if (!pkg || !pkg.isActive) {
      return res.status(404).json({ success: false, message: 'Package not found or inactive' });
    }

    const selectedEggId = Number(eggId ?? pkg.serverConfig?.eggId);
    if (!Number.isSafeInteger(selectedEggId) || selectedEggId < 1) {
      return res.status(400).json({ success: false, message: 'Chagua egg sahihi kabla ya kuanzisha malipo.' });
    }
    const hiddenEgg = await EggAvailability.exists({ eggId: selectedEggId, isAvailable: false });
    if (hiddenEgg) {
      return res.status(400).json({ success: false, message: 'Egg hii imefichwa na admin. Chagua egg nyingine kabla ya kulipa.' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const pricing = pkg?.pricing || {};
    const coinsCost = Number(pricing.coinsCost ?? pkg?.coinsCost ?? 0);
    const usdCost = Number(pricing.usdCost ?? pkg?.usdCost ?? 0);
    const paymentAmountTzs = Math.max(1, Math.round(usdCost));

    // Reserve coins before provisioning so an insufficient balance cannot create an orphan server.
    if (useWalletPayment) {
      const updatedUser = await User.findOneAndUpdate(
        { _id: userId, coins: { $gte: coinsCost } },
        { $inc: { coins: -coinsCost } },
        { new: true }
      );

      if (!updatedUser) {
        return res.status(400).json({ success: false, message: 'Insufficient coins to create this server.' });
      }

      try {
        const serverData = await createServerFromPackage(user, packageId, serverName, { eggId, dockerImage, startupFile, startupCommand, botRepoUrl, sendEmail: false });

        // Record transaction
        const transaction = new Transaction({
          userId,
          type: 'purchase',
          amount: coinsCost,
          currency: 'coins',
          packageId,
          paymentMethod: 'wallet',
          paymentProvider: 'wallet',
          status: 'completed',
          description: `Purchase of ${pkg.name} package`,
          completedAt: new Date(),
          serverId: serverData?.server?.identifier || serverData?.server?.id,
          metadata: { phone: phone || '' }
        });
        await transaction.save();

        await notifyUserAboutPayment(user, transaction, pkg, serverData);

        res.json({
          success: true,
          message: 'Package purchased and server created successfully!',
          data: {
            transactionId: transaction._id,
            coinsDeducted: coinsCost,
            remainingCoins: updatedUser.coins,
            package: {
              name: pkg.name,
              coins: coinsCost
            },
            server: serverData.server
          }
        });
      } catch (error) {
        await User.updateOne({ _id: userId }, { $inc: { coins: coinsCost } });
        console.error('Server creation/payment error:', error.message || error);
        return res.status(500).json({
          success: false,
          message: error.message || 'Failed to create server or deduct coins.'
        });
      }
    } else if (usePalmPesaPayment) {
      const transaction = new Transaction({
        userId,
        type: 'purchase',
        amount: paymentAmountTzs,
        currency: 'TZS',
        packageId,
        paymentMethod: 'palmpesa',
        paymentProvider: 'palmpesa',
        status: 'pending',
        description: `Purchase of ${pkg.name} package`,
        metadata: {
          serverName: serverName || `${pkg.name}-${Date.now()}`,
          eggId: eggId,
          dockerImage: dockerImage,
          startupFile: startupFile,
          startupCommand: startupCommand,
          botRepoUrl: botRepoUrl,
          phone: phone,
          proofText: proofText,
          amountTzs: paymentAmountTzs
        }
      });

      await transaction.save();

      const paymentData = {
        amount: paymentAmountTzs,
        currency: 'TZS',
        reference: transaction._id.toString(),
        description: `${pkg.name} Package - ${user.email}`,
        customerEmail: user.email,
        customerName: user.username,
        customerPhone: phone || user.phone || '',
        coinsAmount: coinsCost,
        metadata: {
          transactionId: transaction._id.toString(),
          packageId: packageId,
          userId: userId.toString()
        }
      };

      const paymentResult = await palmPesaService.createPayment({
        user_id: process.env.PALMPESA_USER_ID,
        vendor: process.env.PALMPESA_VENDOR,
        order_id: transaction._id.toString(),
        customerEmail: paymentData.customerEmail,
        customerName: paymentData.customerName,
        customerPhone: paymentData.customerPhone,
        amount: paymentData.amount,
        currency: 'TZS',
        redirectUrl: process.env.PALMPESA_REDIRECT_URL || process.env.APP_URL,
        cancelUrl: process.env.PALMPESA_CANCEL_URL || `${process.env.APP_URL || ''}/cancel`,
        webhookUrl: process.env.PALMPESA_WEBHOOK_URL || `${process.env.APP_URL || ''}/api/payment/webhook`,
        description: paymentData.description,
        metadata: paymentData.metadata
      });

      if (paymentResult.success) {
        transaction.zenopayTransactionId = paymentResult.orderId || paymentResult.transactionId;
        transaction.zenopayReference = paymentResult.reference;
        transaction.metadata = {
          ...(transaction.metadata || {}),
          palmpesaOrderId: paymentResult.orderId || paymentResult.transactionId,
          paymentUrl: paymentResult.paymentUrl,
          paymentMessage: paymentResult.paymentMessage || paymentResult.raw?.message || 'Please follow the prompt on your phone.',
          paymentInitiated: true,
          autoFulfill: true,
          paymentEndpoint: paymentResult.endpoint || 'palmpesa',
          paymentDetails: paymentResult.details || null
        };
        await transaction.save();

        return res.json({
          success: true,
          message: 'Payment initiated via PalmPesa. Please complete the USSD/mobile prompt and wait for confirmation.',
          data: {
            paymentUrl: paymentResult.paymentUrl,
            paymentMessage: paymentResult.paymentMessage || paymentResult.raw?.message || 'Please follow the prompt on your phone.',
            provider: 'palmpesa',
            transactionId: transaction._id,
            package: {
              name: pkg.name,
              coins: coinsCost,
              usd: usdCost
            },
            paymentInitiated: true,
            gatewayDetails: paymentResult.details || null
          }
        });
      }

      transaction.status = 'failed';
      transaction.notes = paymentResult.error;
      await transaction.save();

      console.error('PalmPesa checkout payment creation failed:', paymentResult);
      return res.status(400).json({
        success: false,
        message: paymentResult.error || 'Failed to initialize PalmPesa payment',
        data: {
          transactionId: transaction._id,
          provider: 'palmpesa',
          gatewayError: paymentResult.error,
          gatewayDetails: paymentResult.details || null
        }
      });
    } else {
      const transaction = new Transaction({
        userId,
        type: 'purchase',
        amount: paymentAmountTzs,
        currency: 'TZS',
        packageId,
        paymentMethod: 'palmpesa',
        paymentProvider: 'palmpesa',
        status: 'pending',
        description: `Purchase of ${pkg.name} package`,
        metadata: { phone: phone || '', amountTzs: paymentAmountTzs }
      });

      await transaction.save();

      const paymentData = {
        amount: paymentAmountTzs,
        currency: 'TZS',
        reference: transaction._id.toString(),
        description: `${pkg.name} Package - ${user.email}`,
        customerEmail: user.email,
        customerName: user.username,
        customerPhone: phone || user.phone || '',
        coinsAmount: coinsCost,
        metadata: {
          transactionId: transaction._id.toString(),
          packageId: packageId,
          userId: userId.toString()
        }
      };

      const paymentResult = await palmPesaService.createPayment({
        user_id: process.env.PALMPESA_USER_ID,
        vendor: process.env.PALMPESA_VENDOR,
        order_id: transaction._id.toString(),
        customerEmail: paymentData.customerEmail,
        customerName: paymentData.customerName,
        customerPhone: paymentData.customerPhone,
        amount: paymentData.amount,
        currency: 'TZS',
        redirectUrl: process.env.PALMPESA_REDIRECT_URL || process.env.APP_URL,
        cancelUrl: process.env.PALMPESA_CANCEL_URL || `${process.env.APP_URL || ''}/cancel`,
        webhookUrl: process.env.PALMPESA_WEBHOOK_URL || `${process.env.APP_URL || ''}/api/payment/webhook`,
        description: paymentData.description,
        metadata: paymentData.metadata
      });

      if (paymentResult.success) {
        transaction.zenopayTransactionId = paymentResult.orderId || paymentResult.transactionId;
        transaction.zenopayReference = paymentResult.reference;
        transaction.metadata = {
          ...(transaction.metadata || {}),
          palmpesaOrderId: paymentResult.orderId || paymentResult.transactionId,
          paymentUrl: paymentResult.paymentUrl
        };
        await transaction.save();

        res.json({
          success: true,
          message: 'Payment initialized',
          data: {
            paymentUrl: paymentResult.paymentUrl,
            provider: 'palmpesa',
            transactionId: transaction._id,
            package: {
              name: pkg.name,
              coins: coinsCost,
              usd: usdCost
            }
          }
        });
      } else {
        transaction.status = 'failed';
        transaction.notes = paymentResult.error;
        await transaction.save();

        res.status(400).json({
          success: false,
          message: paymentResult.error
        });
      }
    }
  } catch (error) {
    console.error('Checkout Error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Verify payment and credit user with coins
 */
router.post('/topup', authenticate, async (req, res) => {
  try {
    const { coins, phone, paymentMethod = 'palmpesa', proofText } = req.body;
    const userId = req.user._id;
    const coinAmount = Number(coins);
    const normalizedPaymentMethod = String(paymentMethod || '').toLowerCase();
    const usePalmPesa = normalizedPaymentMethod === 'palmpesa' || normalizedPaymentMethod === 'review' ? normalizedPaymentMethod === 'palmpesa' : false;
    const useAdminReview = !usePalmPesa;

    if (!coinAmount || coinAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Weka kiasi halali cha coins.' });
    }

    if (usePalmPesa) {
      const configCheck = {
        hasToken: !!process.env.PALMPESA_API_TOKEN,
        hasUserId: !!process.env.PALMPESA_USER_ID,
        hasVendor: !!process.env.PALMPESA_VENDOR,
        token: process.env.PALMPESA_API_TOKEN ? 'set' : 'NOT SET',
        userId: process.env.PALMPESA_USER_ID ? 'set' : 'NOT SET',
        vendor: process.env.PALMPESA_VENDOR ? 'set' : 'NOT SET'
      };
      console.log('PalmPesa config check:', configCheck);
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const amountTzs = Math.max(1, Math.round(coinAmount * Number(process.env.COIN_TOPUP_RATE_TZS || 250)));
    const transaction = new Transaction({
      userId,
      type: 'payment',
      amount: coinAmount,
      currency: 'coins',
      paymentMethod: usePalmPesa ? 'palmpesa' : 'admin',
      paymentProvider: usePalmPesa ? 'palmpesa' : 'admin',
      status: 'pending',
      description: `Coin top-up for ${coinAmount} coins`,
      metadata: {
        type: 'topup',
        coinsAmount: coinAmount,
        phone,
        proofText,
        amountTzs,
        paymentMethod: usePalmPesa ? 'palmpesa' : 'admin'
      }
    });

    await transaction.save();

    if (usePalmPesa) {
      const paymentData = {
        amount: amountTzs,
        currency: 'TZS',
        reference: transaction._id.toString(),
        description: `Coin top-up ${coinAmount} coins - ${user.email}`,
        customerEmail: user.email,
        customerName: user.username,
        customerPhone: phone || user.phone || '',
        metadata: {
          transactionId: transaction._id.toString(),
          type: 'topup',
          coinsAmount: coinAmount,
          userId: userId.toString()
        }
      };

      const paymentResult = await palmPesaService.createPayment({
        user_id: process.env.PALMPESA_USER_ID,
        vendor: process.env.PALMPESA_VENDOR,
        order_id: transaction._id.toString(),
        customerEmail: paymentData.customerEmail,
        customerName: paymentData.customerName,
        customerPhone: paymentData.customerPhone,
        amount: paymentData.amount,
        currency: 'TZS',
        redirectUrl: process.env.PALMPESA_REDIRECT_URL || process.env.APP_URL,
        cancelUrl: process.env.PALMPESA_CANCEL_URL || `${process.env.APP_URL || ''}/cancel`,
        webhookUrl: process.env.PALMPESA_WEBHOOK_URL || `${process.env.APP_URL || ''}/api/payment/webhook`,
        description: paymentData.description,
        metadata: paymentData.metadata
      });

      if (paymentResult.success) {
        transaction.zenopayTransactionId = paymentResult.orderId || paymentResult.transactionId;
        transaction.zenopayReference = paymentResult.reference;
        transaction.metadata = {
          ...(transaction.metadata || {}),
          palmpesaOrderId: paymentResult.orderId || paymentResult.transactionId,
          paymentUrl: paymentResult.paymentUrl,
          paymentInitiated: true,
          autoFulfill: true,
          paymentEndpoint: paymentResult.endpoint || 'palmpesa'
        };
        await transaction.save();

        return res.json({
          success: true,
          message: 'Payment initiated via PalmPesa. Please complete the USSD/mobile prompt and wait for confirmation.',
          data: {
            paymentUrl: paymentResult.paymentUrl,
            paymentMessage: paymentResult.paymentMessage || paymentResult.raw?.message || 'Please follow the prompt on your phone.',
            transactionId: transaction._id,
            provider: 'palmpesa',
            coins: coinAmount,
            amountTzs: amountTzs,
            orderId: paymentResult.orderId || paymentResult.transactionId,
            paymentInitiated: true
          }
        });
      }

      const errorMsg = paymentResult.error || 'Failed to initialize PalmPesa payment';
      console.error('PalmPesa payment creation failed:', {
        error: errorMsg,
        paymentResult,
        requestPayload: {
          order_id: transaction._id.toString(),
          amount: amountTzs,
          phone: phone,
          customerEmail: user.email
        }
      });

      transaction.status = 'failed';
      transaction.notes = `PalmPesa unavailable: ${errorMsg}`;
      transaction.metadata = {
        ...(transaction.metadata || {}),
        gatewayError: errorMsg,
        gatewayDetails: paymentResult.details || null,
        paymentInitializationFailed: true
      };
      await transaction.save();

      return res.json({
        success: false,
        message: `PalmPesa haikuweza kuanzisha malipo ya kweli kwa sasa. Tafadhali jaribu tena baadaye. (${errorMsg})`,
        data: {
          transactionId: transaction._id,
          coins: coinAmount,
          amountTzs: amountTzs,
          provider: 'palmpesa',
          fallback: false,
          gatewayError: errorMsg,
          gatewayDetails: paymentResult.details || null
        }
      });
    }

    return res.json({
      success: true,
      message: 'Maombi yako ya kupakia coins yamepokelewa. Admin ataapprove baada ya kuthibitisha malipo yako.',
      data: {
        transactionId: transaction._id,
        coins: coinAmount,
        amountTzs: amountTzs,
        provider: 'admin'
      }
    });
  } catch (error) {
    console.error('Top-up Error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/verify/:transactionId', authenticate, async (req, res) => {
  try {
    const { transactionId } = req.params;

    const transaction = await Transaction.findById(transactionId)
      .populate('packageId', 'name pricing billingCycle');

    if (!transaction) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }
    if (String(transaction.userId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Huna ruhusa ya transaction hii.' });
    }
    if (transaction.status === 'completed') {
      const isTopup = transaction.metadata?.type === 'topup';
      const currentUser = isTopup
        ? await User.findById(transaction.userId).select('coins').lean()
        : null;
      return res.json({
        success: true,
        message: 'Payment already verified',
        data: {
          status: 'completed',
          transactionId,
          coinsAdded: isTopup ? Number(transaction.metadata?.coinsAmount ?? transaction.amount ?? 0) : 0,
          userCoins: currentUser?.coins,
          ...getPaymentDeliveryDetails(transaction)
        }
      });
    }

    if (transaction.status === 'processing') {
      return res.json({
        success: true,
        message: 'Payment is being processed.',
        data: { status: 'pending', transactionId }
      });
    }

    if (transaction.status === 'pending' && transaction.metadata?.kind === 'bot-script' && !transaction.metadata?.paymentInitiated) {
      return res.json({
        success: true,
        message: 'PalmPesa checkout is still being prepared.',
        data: { status: 'pending', transactionId }
      });
    }

    const verificationResult = await palmPesaService.verifyPayment(
      transaction.zenopayTransactionId
    );

    if (verificationResult.success) {
      const verifiedStatus = String(verificationResult.paymentStatus || '').toLowerCase();
      if (['success', 'successful', 'completed', 'complete', 'succeeded', 'paid', 'confirmed', 'approved'].includes(verifiedStatus)) {
        const result = await fulfillSuccessfulTransaction(transactionId);
        const completedTransaction = result.transaction;
        if (completedTransaction.status !== 'completed') {
          return res.json({
            success: true,
            message: 'Payment is being processed.',
            data: { status: 'pending', transactionId }
          });
        }
        const isTopup = completedTransaction.metadata?.type === 'topup';
        const isGeneric = completedTransaction.type === 'generic' || completedTransaction.metadata?.type === 'generic';
        res.json({
          success: true,
          message: result.alreadyProcessed ? 'Payment already fulfilled' : isTopup ? 'Payment verified and coins credited' : 'Payment verified and service delivered',
          data: {
            status: 'completed',
            transactionId,
            coinsAdded: isTopup ? Number(completedTransaction.metadata?.coinsAmount ?? completedTransaction.amount ?? 0) : 0,
            userCoins: result.userCoins,
            package: isGeneric ? 'Generic Payment' : completedTransaction.packageId?.name || 'Coins Top-up',
            server: result.serverData?.server || null,
            ...getPaymentDeliveryDetails(completedTransaction)
          }
        });
      } else if (verificationResult.paymentStatus === 'pending') {
        res.json({
          success: true,
          message: 'Payment is still pending',
          data: { status: 'pending', transactionId }
        });
      } else {
        transaction.status = 'failed';
        await transaction.save();

        res.status(400).json({
          success: false,
          message: `Payment verification failed: ${verificationResult.paymentStatus}`
        });
      }
    } else {
      res.status(400).json({
        success: false,
        message: verificationResult.error
      });
    }
  } catch (error) {
    console.error('Verify Error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Generic payment endpoint - process payments without server/coin purchase
 * For any payment purpose (donations, fees, etc.)
 */
router.post('/generic', authenticate, async (req, res) => {
  try {
    const { amount, description, paymentMethod = 'palmpesa', phone } = req.body;
    const userId = req.user._id;

    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Valid amount required' });
    }

    if (!description || String(description).trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Description required' });
    }

    const normalizedPaymentMethod = String(paymentMethod || '').toLowerCase();
    const usePalmPesa = normalizedPaymentMethod === 'palmpesa';
    const useAdmin = normalizedPaymentMethod === 'admin' || normalizedPaymentMethod === 'review';

    if (!usePalmPesa && !useAdmin) {
      return res.status(400).json({ success: false, message: 'Unsupported payment method. Use palmpesa or admin.' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const amountTzs = Math.max(1, Math.round(Number(amount)));

    const transaction = new Transaction({
      userId,
      type: 'generic',
      amount: amountTzs,
      currency: 'TZS',
      paymentMethod: usePalmPesa ? 'palmpesa' : useAdmin ? 'admin' : 'other',
      paymentProvider: usePalmPesa ? 'palmpesa' : useAdmin ? 'admin' : 'other',
      status: 'pending',
      description: String(description).trim(),
      metadata: {
        type: 'generic',
        amountTzs: amountTzs,
        phone: phone || '',
        purpose: String(description).trim()
      }
    });

    await transaction.save();

    if (usePalmPesa) {
      const paymentData = {
        amount: amountTzs,
        currency: 'TZS',
        reference: transaction._id.toString(),
        description: `${String(description).trim()} - ${user.email}`,
        customerEmail: user.email,
        customerName: user.username,
        customerPhone: phone || user.phone || '',
        metadata: {
          transactionId: transaction._id.toString(),
          type: 'generic',
          userId: userId.toString()
        }
      };

      const paymentResult = await palmPesaService.createPayment({
        user_id: process.env.PALMPESA_USER_ID,
        vendor: process.env.PALMPESA_VENDOR,
        order_id: transaction._id.toString(),
        customerEmail: paymentData.customerEmail,
        customerName: paymentData.customerName,
        customerPhone: paymentData.customerPhone,
        amount: paymentData.amount,
        currency: 'TZS',
        redirectUrl: process.env.PALMPESA_REDIRECT_URL || process.env.APP_URL,
        cancelUrl: process.env.PALMPESA_CANCEL_URL || `${process.env.APP_URL || ''}/cancel`,
        webhookUrl: process.env.PALMPESA_WEBHOOK_URL || `${process.env.APP_URL || ''}/api/payment/webhook`,
        description: paymentData.description,
        metadata: paymentData.metadata
      });

      if (paymentResult.success) {
        transaction.zenopayTransactionId = paymentResult.orderId || paymentResult.transactionId;
        transaction.zenopayReference = paymentResult.reference;
        transaction.metadata = {
          ...(transaction.metadata || {}),
          palmpesaOrderId: paymentResult.orderId || paymentResult.transactionId,
          paymentUrl: paymentResult.paymentUrl,
          paymentMessage: paymentResult.paymentMessage || paymentResult.raw?.message || 'Please follow the prompt on your phone.',
          paymentInitiated: true,
          autoFulfill: true,
          paymentEndpoint: paymentResult.endpoint || 'palmpesa'
        };
        await transaction.save();

        return res.json({
          success: true,
          message: 'Generic payment initiated via PalmPesa. Please complete the USSD/mobile prompt and wait for confirmation.',
          data: {
            paymentUrl: paymentResult.paymentUrl,
            paymentMessage: paymentResult.paymentMessage || paymentResult.raw?.message || 'Please follow the prompt on your phone.',
            transactionId: transaction._id,
            provider: 'palmpesa',
            amount: amountTzs,
            currency: 'TZS',
            description: String(description).trim(),
            paymentInitiated: true
          }
        });
      }

      const errorMsg = paymentResult.error || 'Failed to initialize PalmPesa payment';
      console.error('PalmPesa generic payment creation failed:', {
        error: errorMsg,
        paymentResult,
        requestPayload: {
          order_id: transaction._id.toString(),
          amount: amountTzs,
          phone: phone,
          customerEmail: user.email
        }
      });

      transaction.status = 'pending';
      transaction.notes = `PalmPesa unavailable: ${errorMsg}`;
      transaction.metadata = {
        ...(transaction.metadata || {}),
        gatewayError: errorMsg,
        gatewayDetails: paymentResult.details || null,
        fallbackMode: 'manual-review',
        paymentInstructions: `Tafadhali lipa kwa PalmPesa kwa kutumia namba ${phone || user.phone || 'iliyowekwa'} na uandike transaction ${transaction._id}`
      };
      await transaction.save();

      return res.json({
        success: false,
        message: `PalmPesa haikuweza kuanzisha malipo ya kweli kwa sasa. Tafadhali jaribu tena baadaye. (${errorMsg})`,
        data: {
          transactionId: transaction._id,
          amount: amountTzs,
          currency: 'TZS',
          provider: 'palmpesa',
          fallback: true,
          gatewayError: errorMsg,
          gatewayDetails: paymentResult.details || null,
          paymentInstructions: `Tafadhali lipa kwa PalmPesa kwa kutumia namba ${phone || user.phone || 'iliyowekwa'} na uandike transaction ${transaction._id}`
        }
      });
    }

    // Admin review mode
    return res.json({
      success: true,
      message: 'Generic payment request received. Admin ataapprove baada ya kuthibitisha malipo yako.',
      data: {
        transactionId: transaction._id,
        amount: amountTzs,
        currency: 'TZS',
        provider: 'admin',
        description: String(description).trim()
      }
    });
  } catch (error) {
    console.error('Generic Payment Error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Webhook endpoint for PalmPesa callbacks
 */
router.post('/webhook', async (req, res) => {
  try {
    const signature = req.headers['x-palmpesa-signature'] || req.headers['x-signature'] || req.headers['signature'];
    const payload = JSON.stringify(req.body || {});

    if (!palmPesaService.validateWebhookSignature(payload, signature)) {
      return res.status(400).json({ success: false, message: 'Invalid signature' });
    }

    const webhookData = req.body?.data && typeof req.body.data === 'object' ? req.body.data : {};
    const webhookResult = webhookData?.result && typeof webhookData.result === 'object' ? webhookData.result : {};
    const reference = req.body?.reference || req.body?.order_id || req.body?.transaction_id || req.body?.transid
      || req.body?.orderId || webhookData.reference || webhookData.order_id || webhookData.orderId
      || webhookData.transaction_id || webhookData.transid || webhookResult.reference || webhookResult.order_id
      || webhookResult.orderId || webhookResult.transaction_id || webhookResult.transid;
    const transaction = await Transaction.findById(reference).catch(() => null);
    const fallbackTransaction = reference
      ? await Transaction.findOne({
        $or: [
          { zenopayReference: reference },
          { zenopayTransactionId: reference },
          { 'metadata.palmpesaOrderId': reference }
        ]
      }).catch(() => null)
      : null;
    const targetTransaction = transaction || fallbackTransaction;

    const status = String(req.body?.status || req.body?.payment_status || req.body?.paymentStatus
      || req.body?.result || webhookData.status || webhookData.payment_status || webhookData.paymentStatus
      || webhookData.result || webhookResult.status || webhookResult.payment_status || webhookResult.paymentStatus || '').toLowerCase().trim();
    const shouldCredit = ['success', 'successful', 'completed', 'complete', 'succeeded', 'paid', 'confirmed', 'approved'].includes(status);
    const shouldFail = ['failed', 'cancelled', 'rejected', 'usercancelled'].includes(status);

    if (!targetTransaction) {
      const externalPayment = reference
        ? await ExternalPayment.findOne({ $or: [{ providerOrderId: reference }, { merchantOrderId: reference }] })
        : null;

      if (!externalPayment) {
        console.warn(`Transaction ${reference} not found`);
        return res.status(404).json({ success: false, message: 'Transaction not found' });
      }

      const webhookAmount = Number(req.body?.amount ?? webhookData.amount ?? webhookResult.amount);
      if (shouldCredit && Number.isFinite(webhookAmount) && webhookAmount > 0 && webhookAmount !== externalPayment.amount) {
        return res.status(400).json({ success: false, message: 'Payment amount does not match order.' });
      }

      if (shouldCredit && externalPayment.status !== 'completed') {
        externalPayment.status = 'completed';
        externalPayment.completedAt = new Date();
        await externalPayment.save();
      } else if (shouldFail && externalPayment.status === 'pending') {
        externalPayment.status = 'failed';
        externalPayment.notes = JSON.stringify(req.body).slice(0, 2000);
        await externalPayment.save();
      }

      if (shouldCredit && externalPayment.status === 'completed') {
        await notifyExternalPaymentBySms(externalPayment);
      }

      if ((shouldCredit || shouldFail) && !externalPayment.webhookSentAt && process.env.EXTERNAL_PAYMENT_WEBHOOK_URL) {
        const callbackUrl = process.env.EXTERNAL_PAYMENT_WEBHOOK_URL;
        if (!/^https:\/\//i.test(callbackUrl)) {
          throw new Error('EXTERNAL_PAYMENT_WEBHOOK_URL must use HTTPS.');
        }
        const callbackBody = {
          event: shouldCredit ? 'payment.completed' : 'payment.failed',
          data: {
            orderId: externalPayment.merchantOrderId,
            paymentId: externalPayment._id,
            amount: externalPayment.amount,
            currency: externalPayment.currency,
            status: externalPayment.status,
            completedAt: externalPayment.completedAt || null
          }
        };
        const callbackPayload = JSON.stringify(callbackBody);
        const activeCredential = await getActiveApiKeyConfig();
        const callbackSecret = activeCredential.webhookSecret || '';
        if (!callbackSecret) throw new Error('External payment webhook secret is not configured.');
        const callbackSignature = require('crypto').createHmac('sha256', callbackSecret).update(callbackPayload).digest('hex');
        await axios.post(callbackUrl, callbackBody, {
          headers: {
            'Content-Type': 'application/json',
            'X-Payment-Signature': `sha256=${callbackSignature}`,
            'X-Payment-Event-Id': `${externalPayment.merchantOrderId}:${externalPayment.status}`
          },
          timeout: 10000
        });
        externalPayment.webhookSentAt = new Date();
        await externalPayment.save();
      }

      return res.json({ success: true, message: 'External payment webhook processed.' });
    }

    if (shouldCredit) {
      await fulfillSuccessfulTransaction(targetTransaction._id);
    } else if (shouldFail) {
      targetTransaction.status = 'failed';
      targetTransaction.notes = targetTransaction.notes || JSON.stringify(req.body);
      await targetTransaction.save();
    } else {
      targetTransaction.status = 'pending';
      targetTransaction.notes = targetTransaction.notes || JSON.stringify(req.body);
      await targetTransaction.save();
    }

    res.json({ success: true, message: 'Webhook processed' });
  } catch (error) {
    console.error('Webhook Error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Get user transaction history
 */
router.get('/transactions', authenticate, async (req, res) => {
  try {
    const userId = req.user._id;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const transactions = await Transaction.find({ userId })
      .populate('packageId', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const total = await Transaction.countDocuments({ userId });

    res.json({
      success: true,
      data: transactions,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Get payment methods
 */
router.get('/methods', (req, res) => {
  try {
    const methods = palmPesaService.getAvailablePaymentMethods();
    res.json({ success: true, data: methods });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/debug/config', requireAdmin, (req, res) => {
  const config = {
    palmpesaConfigured: {
      apiToken: !!process.env.PALMPESA_API_TOKEN,
      userId: !!process.env.PALMPESA_USER_ID,
      baseUrl: process.env.PALMPESA_BASE_URL || 'not set',
      vendor: process.env.PALMPESA_VENDOR || 'not set',
      webhookUrl: process.env.PALMPESA_WEBHOOK_URL || 'not set'
    },
    coinTopupRate: process.env.COIN_TOPUP_RATE_TZS || 'not set',
    appUrl: process.env.APP_URL || 'not set'
  };
  res.json({ success: true, data: config });
});

router.post('/debug/test-payment', requireAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const testPayload = {
      user_id: process.env.PALMPESA_USER_ID,
      vendor: process.env.PALMPESA_VENDOR,
      order_id: `TEST-${Date.now()}`,
      customerEmail: user.email,
      customerName: user.username,
      customerPhone: '255744000000',
      amount: 1000,
      currency: 'TZS',
      webhookUrl: process.env.PALMPESA_WEBHOOK_URL || `${process.env.APP_URL || ''}/api/payment/webhook`,
      description: 'Test payment to verify PalmPesa configuration',
      address: 'Dar es Salaam',
      postcode: '00000'
    };

    console.log('Testing PalmPesa with payload:', testPayload);
    const result = await palmPesaService.createPayment(testPayload);
    
    res.json({
      success: true,
      message: 'Test payment result',
      data: {
        result,
        payload: testPayload,
        configStatus: {
          hasApiToken: !!process.env.PALMPESA_API_TOKEN,
          hasUserId: !!process.env.PALMPESA_USER_ID,
          hasVendor: !!process.env.PALMPESA_VENDOR,
          hasWebhook: !!process.env.PALMPESA_WEBHOOK_URL
        }
      }
    });
  } catch (err) {
    console.error('Test payment error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/admin/all', requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find()
      .populate('userId', 'username email')
      .populate('packageId', 'name')
      .sort({ createdAt: -1 })
      .limit(100);

    res.json({ success: true, data: transactions });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Summary of payments grouped by provider and external total
router.get('/admin/summary', requireAdmin, async (req, res) => {
  try {
    const actualAmountTzs = {
      $cond: [
        { $eq: ['$metadata.type', 'topup'] },
        { $ifNull: ['$metadata.amountTzs', 0] },
        { $ifNull: ['$metadata.amountTzs', '$amount'] }
      ]
    };
    const pipeline = [
      {
        $match: {
          status: 'completed',
          paymentProvider: { $in: ['palmpesa', 'zenopay', 'admin'] },
          type: { $ne: 'admin_adjustment' }
        }
      },
      {
        $group: {
          _id: '$paymentProvider',
          totalAmount: { $sum: actualAmountTzs },
          count: { $sum: 1 }
        }
      }
    ];

    const byProvider = await Transaction.aggregate(pipeline).exec();

    const externalPaymentFilter = {
      type: 'generic',
      status: 'completed',
      paymentProvider: { $in: ['palmpesa', 'zenopay', 'admin'] }
    };
    const genericCount = await Transaction.countDocuments(externalPaymentFilter);
    const genericTotal = await Transaction.aggregate([
      { $match: externalPaymentFilter },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$metadata.amountTzs', '$amount'] } } } }
    ]).then(result => result[0]?.total || 0);

    const externalTotal = byProvider.reduce((sum, provider) => sum + Number(provider.totalAmount || 0), 0);

    res.json({ success: true, data: { byProvider, externalTotal, externalCount: byProvider.reduce((sum, provider) => sum + provider.count, 0), genericCount, genericTotal } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/admin/:transactionId/approve', requireAdmin, async (req, res) => {
  let transaction;
  try {
    transaction = await Transaction.findOneAndUpdate(
      { _id: req.params.transactionId, status: 'pending' },
      { $set: { status: 'processing', processedBy: req.user?._id } },
      { new: true }
    );
    if (!transaction) {
      const existing = await Transaction.findById(req.params.transactionId).select('status');
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Transaction not found' });
      }
      return res.status(409).json({ success: false, message: `Transaction is already ${existing.status}.` });
    }

    if (transaction.paymentProvider === 'palmpesa') {
      const verificationResult = await palmPesaService.verifyPayment(transaction.zenopayTransactionId);
      const verifiedStatus = String(verificationResult.paymentStatus || '').toLowerCase();
      const isPaid = verificationResult.success && ['success', 'successful', 'completed', 'complete', 'succeeded', 'paid', 'confirmed', 'approved'].includes(verifiedStatus);

      if (!isPaid) {
        transaction.status = verifiedStatus === 'failed' || verifiedStatus === 'cancelled' ? 'failed' : 'pending';
        transaction.notes = `PalmPesa haijathibitisha malipo: ${verifiedStatus || verificationResult.error || 'pending'}`;
        await transaction.save();
        return res.status(409).json({ success: false, message: 'PalmPesa bado haijathibitisha malipo. Admin hawezi ku-credit coins manually.' });
      }

      transaction.status = 'pending';
      await transaction.save();
      const result = await fulfillSuccessfulTransaction(transaction._id);
      return res.json({
        success: true,
        message: 'Malipo ya PalmPesa yamethibitishwa na coins zimewekwa moja kwa moja.',
        data: { transactionId: transaction._id, status: 'completed', userCoins: result.userCoins }
      });
    }

    const user = await User.findById(transaction.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Handle generic payments - just mark as completed
    if (transaction.type === 'generic') {
      transaction.status = 'completed';
      transaction.completedAt = new Date();
      transaction.notes = transaction.notes || 'Approved manually by admin';
      transaction.processedBy = req.user?._id;
      await transaction.save();
      await writeAuditLog(req, 'payment.approved', { type: 'Transaction', id: transaction._id }, { type: transaction.type, amount: transaction.amount });

      await sendEmail({
        to: user.email,
        subject: 'Malipo yako yameidhinishwa',
        html: `<h1 style="margin:0 0 16px;color:#173638;font-size:24px;">Malipo yameidhinishwa</h1><p>Malipo yako ya <strong>${escapeHtml(transaction.description)}</strong> yenye thamani ya <strong>TSh ${escapeHtml(transaction.amount)}</strong> yameidhinishwa na kukamilishwa.</p><p><strong>Namba ya muamala:</strong> ${escapeHtml(transaction._id)}</p><p>Asante kwa kutumia huduma zetu.</p>`,
        text: `Malipo yako ya "${transaction.description}" yameidhinishwa na kukamilishwa. Namba ya muamala: ${transaction._id}. Asante kwa kutumia huduma zetu.`
      }).catch(err => console.error('Failed to send approval email:', err));
      await notifyUserBySmsAfterPayment(user, transaction, transaction.description || 'Payment');

      return res.json({
        success: true,
        message: 'Generic payment approved',
        data: { transactionId: transaction._id, status: 'completed' }
      });
    }

    // Handle server/coin purchase payments
    if (transaction.type === 'purchase' && transaction.packageId) {
      const pkg = await ServerPackage.findById(transaction.packageId);
      const serverName = transaction.metadata?.serverName || `${pkg?.name || 'server'}-${Date.now()}`;
      const serverData = await createServerFromPackage(user, transaction.packageId, serverName, {
        sendEmail: false,
        eggId: transaction.metadata?.eggId,
        dockerImage: transaction.metadata?.dockerImage,
        startupFile: transaction.metadata?.startupFile,
        startupCommand: transaction.metadata?.startupCommand,
        botRepoUrl: transaction.metadata?.botRepoUrl
      });
      transaction.serverId = serverData?.server?.identifier || serverData?.server?.id;
      transaction.notes = transaction.notes || `Server created after admin approval: ${serverName}`;
      transaction.processedBy = req.user?._id;
      transaction.status = 'completed';
      transaction.completedAt = new Date();
      await transaction.save();
      await writeAuditLog(req, 'payment.approved_server_created', { type: 'Transaction', id: transaction._id }, { serverId: transaction.serverId });
      await notifyUserAboutPayment(user, transaction, pkg, serverData);
      await notifyUserBySmsAfterPayment(user, transaction, pkg?.name || 'Server', 'server-package');

      return res.json({ success: true, message: 'Payment approved and server created', data: { server: serverData?.server } });
    }

    // Handle coin top-up
    const coinsToAdd = transaction.metadata?.coinsAmount || transaction.amount || 0;
    user.coins = (user.coins || 0) + Number(coinsToAdd);
    await user.save();

    transaction.status = 'completed';
    transaction.completedAt = new Date();
    transaction.notes = transaction.notes || 'Approved manually by admin';
    transaction.processedBy = req.user?._id;
    await transaction.save();
    await writeAuditLog(req, 'payment.approved_coins_credited', { type: 'Transaction', id: transaction._id }, { coins: coinsToAdd, userId: user._id });

    await notifyUserAboutPayment(user, transaction, { name: 'Coins Top-up' }, null);
    await notifyUserBySmsAfterPayment(user, transaction, 'Coins top-up', 'topup');

    res.json({ success: true, message: 'Payment approved and coins credited', data: { coins: user.coins } });
  } catch (error) {
    if (transaction?._id && transaction.status === 'processing') {
      await Transaction.findByIdAndUpdate(transaction._id, {
        $set: { status: 'failed', notes: error.message || 'Fulfillment failed.' }
      }).catch(() => {});
    }
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
