const normalizePhone = (phone) => {
  const value = String(phone || '').replace(/\D/g, '');
  if (!value) return '';
  if (value.startsWith('255')) return value;
  if (value.startsWith('0') && value.length === 10) return `255${value.slice(1)}`;
  if ((value.startsWith('6') || value.startsWith('7')) && value.length === 9) return `255${value}`;
  return value;
};

const MAX_SMS_LENGTH = 160;

function formatAmount(amount) {
  return Number(amount || 0).toLocaleString('en-TZ');
}

function buildPaymentMessage({ amount, currency = 'TZS', transactionId, product, serviceType }) {
  const safeProduct = String(product || 'MickeyPanel').replace(/\s+/g, ' ').trim().slice(0, 40);
  const normalizedCurrency = String(currency || 'TZS').toUpperCase();
  const amountLabel = normalizedCurrency === 'TZS'
    ? `TZS ${formatAmount(amount)}`
    : `${formatAmount(amount)} ${normalizedCurrency}`;
  const productKey = String(product || '').toLowerCase();
  const type = serviceType || (productKey.includes('coin') || productKey.includes('top-up') || productKey.includes('topup')
    ? 'topup'
    : productKey.includes('script') ? 'bot-script' : 'service');
  const reference = String(transactionId || 'N/A');
  const message = type === 'topup'
    ? `MickeyPanel: Malipo ya kuongeza salio (${amountLabel}) yamepokelewa. Kumbukumbu: ${reference}. Asante.`
    : type === 'bot-script'
      ? `MickeyPanel: Malipo ya script ${safeProduct} (${amountLabel}) yamepokelewa. Pakua kwenye dashibodi. Kumb: ${reference}.`
      : type === 'server-package'
        ? `MickeyPanel: Server ${safeProduct} iko tayari; malipo ya ${amountLabel} yamepokelewa. Kumb: ${reference}.`
        : `MickeyPanel: Malipo ya ${amountLabel} ya huduma ${safeProduct} yamepokelewa. Kumbukumbu: ${reference}. Asante.`;
  return message.length > MAX_SMS_LENGTH ? message.slice(0, MAX_SMS_LENGTH - 3).trimEnd() + '...' : message;
}

function buildLoginMessage(at = new Date()) {
  const loginTime = new Date(at).toLocaleString('sw-TZ', {
    timeZone: 'Africa/Dar_es_Salaam',
    dateStyle: 'short',
    timeStyle: 'short'
  });
  return `MickeyPanel: Akaunti yako imeingia ${loginTime}. Ikiwa si wewe, badili nenosiri na wasiliana na msaada.`;
}

let sdkPromise;

async function getClient() {
  const apiKey = process.env.SMSTAPSA_API_KEY || process.env.TAPSA_API_KEY;
  if (!apiKey) return null;
  sdkPromise ||= import('sms-bulk-tz').then((sdk) => {
    const TapsaSMS = [sdk.TapsaSMS, sdk.default, sdk.SmsBulkTz].find((candidate) => typeof candidate === 'function');
    if (!TapsaSMS) throw new Error('sms-bulk-tz TapsaSMS constructor was not found.');
    const baseUrl = process.env.SMSTAPSA_BASE_URL || process.env.TAPSA_BASE_URL || 'https://api.smstapsa.my.id';
    return new TapsaSMS({
      apiKey,
      baseUrl,
      timeout: Number(process.env.SMSTAPSA_TIMEOUT_MS || process.env.TAPSA_TIMEOUT_MS || 30000)
    });
  }).catch((error) => {
    sdkPromise = null;
    throw new Error(`SMS client initialization failed: ${error.message}`);
  });
  return sdkPromise;
}

function getSendSmsMethod(client) {
  const method = client.sendSMS || client.sendSms;
  if (typeof method !== 'function') throw new Error('SMSTAPSA client does not provide sendSMS().');
  return method.bind(client);
}

function isSuccessfulRecipient(recipient) {
  return /^(success|sent|delivered)$/i.test(String(recipient?.status || ''));
}

function getSenderId() {
  return process.env.SMSTAPSA_SENDER_ID || process.env.TAPSA_SENDER_ID || 'TAPSA';
}

function normalizeSmsDeliveryReport(payload = {}) {
  const providerStatus = String(payload.status || '').trim().toLowerCase();
  const successfulStatuses = ['success', 'sent', 'delivered'];
  const failedStatuses = ['failed', 'rejected', 'undelivered', 'expired'];
  const occurredAt = payload.occurredAt ? new Date(payload.occurredAt) : new Date();
  const deliveryStatus = typeof payload.success === 'boolean'
    ? payload.success ? 'delivered' : 'failed'
    : successfulStatuses.includes(providerStatus)
      ? 'delivered'
      : failedStatuses.includes(providerStatus)
        ? 'failed'
        : 'unknown';

  return {
    messageId: String(payload.messageId || '').trim(),
    deliveryStatus,
    failureReason: payload.failureReason ? String(payload.failureReason).slice(0, 500) : null,
    occurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt
  };
}

async function sendPaymentConfirmation({ phone, amount, currency = 'TZS', transactionId, product, serviceType }) {
  const normalizedPhone = normalizePhone(phone);
  if (!/^255[67]\d{8}$/.test(normalizedPhone)) return { sent: false, skipped: true, reason: 'Namba ya simu si sahihi.' };

  const client = await getClient();
  if (!client) return { sent: false, skipped: true, reason: 'SMSTAPSA_API_KEY is not configured.' };

  const message = buildPaymentMessage({ amount, currency, transactionId, product, serviceType });
  const result = await getSendSmsMethod(client)(
    { phoneNumbers: [normalizedPhone], message, senderId: getSenderId() }
  );
  const recipients = Array.isArray(result?.recipients) ? result.recipients : [];
  const recipient = recipients.find((item) => normalizePhone(item?.number) === normalizedPhone) || recipients[0];
  const sent = recipient ? isSuccessfulRecipient(recipient) : result?.success === true;
  return {
    sent,
    phone: normalizedPhone,
    message,
    result,
    messageId: recipient?.messageId || null,
    providerStatus: recipient?.status || null,
    reason: sent ? null : recipient?.failureReason || recipient?.status || result?.message || 'SMS haikufika kwa mpokeaji.'
  };
}

async function sendTextMessage({ phoneNumbers, message }) {
  const normalizedPhones = [...new Set((Array.isArray(phoneNumbers) ? phoneNumbers : [phoneNumbers])
    .map(normalizePhone)
    .filter((phone) => /^255[67]\d{8}$/.test(phone)))];
  if (!normalizedPhones.length) return { sent: false, skipped: true, reason: 'Hakuna namba sahihi ya kupokea SMS.' };

  const text = String(message || '').trim();
  if (!text) return { sent: false, skipped: true, reason: 'Ujumbe wa SMS hauwezi kuwa tupu.' };
  if (text.length > MAX_SMS_LENGTH) return { sent: false, skipped: true, reason: `Ujumbe wa SMS usizidi herufi ${MAX_SMS_LENGTH}.` };

  const client = await getClient();
  if (!client) return { sent: false, skipped: true, reason: 'SMSTAPSA_API_KEY is not configured.' };

  const result = await getSendSmsMethod(client)(
    { phoneNumbers: normalizedPhones, message: text, senderId: getSenderId() }
  );
  const recipients = Array.isArray(result?.recipients) ? result.recipients : [];
  const successfulCount = recipients.length
    ? recipients.filter(isSuccessfulRecipient).length
    : result?.success === false ? 0 : normalizedPhones.length;
  return {
    sent: successfulCount > 0,
    count: successfulCount,
    phoneNumbers: normalizedPhones,
    result,
    reason: successfulCount > 0 ? null : result?.message || 'SMS hazikutumwa kwa wapokeaji.'
  };
}

module.exports = { normalizePhone, buildLoginMessage, buildPaymentMessage, normalizeSmsDeliveryReport, sendPaymentConfirmation, sendTextMessage };
