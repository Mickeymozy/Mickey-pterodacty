const nodemailer = require('nodemailer');

function inferSmtpProvider(email) {
  const domain = String(email || '').split('@')[1]?.toLowerCase();
  if (['gmail.com', 'googlemail.com'].includes(domain)) return { host: 'smtp.gmail.com', port: 587 };
  if (['outlook.com', 'hotmail.com', 'live.com'].includes(domain)) return { host: 'smtp-mail.outlook.com', port: 587 };
  if (domain === 'office365.com') return { host: 'smtp.office365.com', port: 587 };
  if (domain === 'yahoo.com' || domain?.endsWith('.yahoo.com')) return { host: 'smtp.mail.yahoo.com', port: 465 };
  if (domain === 'zoho.com' || domain?.endsWith('.zoho.com')) return { host: 'smtp.zoho.com', port: 465 };
  if (domain === 'icloud.com' || domain === 'me.com') return { host: 'smtp.mail.me.com', port: 587 };
  return { host: '', port: 587 };
}

function resolveEmailConfig(env = {}) {
  const inferred = inferSmtpProvider(env.SMTP_USER);
    const smtpUrl = String(env.SMTP_URL || '').trim();
    let smtpUrlDefaults = {};
    if (smtpUrl) {
      try {
        const parsedUrl = new URL(smtpUrl);
        smtpUrlDefaults = {
          host: parsedUrl.hostname,
          port: Number(parsedUrl.port) || (parsedUrl.protocol === 'smtps:' ? 465 : 587),
          secure: parsedUrl.protocol === 'smtps:',
          user: decodeURIComponent(parsedUrl.username || '')
        };
      } catch (error) {
        smtpUrlDefaults = {};
      }
    }
    const smtpHost = String(env.SMTP_HOST || smtpUrlDefaults.host || inferred.host).trim();
    const smtpPortValue = Number(env.SMTP_PORT || smtpUrlDefaults.port || inferred.port);
    const smtpPort = Number.isInteger(smtpPortValue) && smtpPortValue > 0 ? smtpPortValue : 587;
  const secureValue = String(env.SMTP_SECURE || '').trim().toLowerCase();
    const smtpSecure = secureValue ? ['true', '1', 'yes'].includes(secureValue) : (smtpUrl ? Boolean(smtpUrlDefaults.secure) : smtpPort === 465);
    const smtpUser = String(env.SMTP_USER || smtpUrlDefaults.user || '').trim();
  const smtpPass = String(env.SMTP_PASS || '');
  const smtpFrom = String(env.SMTP_FROM || smtpUser).trim();
  const resendFrom = String(env.RESEND_FROM || smtpFrom).trim();
  const appUrl = String(env.APP_URL || (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : 'https://mickey-pterodacty.vercel.app')).replace(/\/$/, '');

  return {
    smtpUrl,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPass,
    smtpFrom,
    resendFrom,
    smtpFromName: String(env.SMTP_FROM_NAME || 'MickeyPanel').trim(),
    resendApiKey: String(env.RESEND_API_KEY || '').trim(),
    appUrl,
    supportEmail: String(env.SUPPORT_EMAIL || smtpFrom).trim(),
    brandColor: String(env.EMAIL_BRAND_COLOR || '#0f766e').trim()
  };
}

const emailConfig = resolveEmailConfig(process.env);
const {
  smtpUrl: SMTP_URL,
  smtpHost: SMTP_HOST,
  smtpPort: SMTP_PORT,
  smtpSecure: SMTP_SECURE,
  smtpUser: SMTP_USER,
  smtpPass: SMTP_PASS,
  smtpFrom: SMTP_FROM,
  smtpFromName: SMTP_FROM_NAME,
  resendFrom: RESEND_FROM,
  resendApiKey: RESEND_API_KEY,
  appUrl: APP_URL,
  supportEmail: SUPPORT_EMAIL,
  brandColor: BRAND_COLOR
} = emailConfig;

let transporter = null;

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[character]));
}

function htmlToText(html = '') {
  return String(html)
    .replace(/<\/(?:p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function wrapEmailHtml({ subject, html, text }) {
  if (!html) {
    html = `<p style="margin:0; white-space:pre-line;">${escapeHtml(text || '')}</p>`;
  }

  if (/<html[\s>]/i.test(html)) return html;

  const preheader = escapeHtml(String(text || subject || '').replace(/\s+/g, ' ').trim().slice(0, 140));
  return `<!doctype html>
<html lang="sw">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="x-apple-disable-message-reformatting">
    <title>${escapeHtml(subject || SMTP_FROM_NAME)}</title>
  </head>
  <body style="margin:0; padding:0; background:#eef3f5; color:#172a2b; font-family:Arial,Helvetica,sans-serif;">
    <div style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">${preheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef3f5; width:100%;">
      <tr>
        <td align="center" style="padding:32px 14px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px; width:100%;">
            <tr>
              <td style="padding:0 8px 16px;">
                <a href="${APP_URL}" style="color:${BRAND_COLOR}; text-decoration:none; font-size:20px; font-weight:700; letter-spacing:.2px;">${escapeHtml(SMTP_FROM_NAME)}</a>
              </td>
            </tr>
            <tr>
              <td style="background:#ffffff; border:1px solid #dbe5e6; border-radius:16px; padding:32px 30px; box-shadow:0 8px 24px rgba(23,42,43,.07);">
                <div style="font-size:15px; line-height:1.7;">${html}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:20px 8px 0; color:#718083; font-size:12px; line-height:1.6;">
                <p style="margin:0 0 6px;">Ujumbe huu umetumwa na ${escapeHtml(SMTP_FROM_NAME)}.</p>
                <p style="margin:0;">${SUPPORT_EMAIL ? `Msaada: <a href="mailto:${escapeHtml(SUPPORT_EMAIL)}" style="color:${BRAND_COLOR};">${escapeHtml(SUPPORT_EMAIL)}</a> · ` : ''}<a href="${APP_URL}" style="color:${BRAND_COLOR};">Fungua dashboard</a></p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

if (!RESEND_API_KEY && (SMTP_URL || SMTP_HOST && SMTP_USER && SMTP_PASS)) {
  const transportOptions = {
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    pool: !process.env.VERCEL,
    maxConnections: 3
  };
  try {
    transporter = SMTP_URL
      ? nodemailer.createTransport(SMTP_URL, transportOptions)
      : nodemailer.createTransport({
          ...transportOptions,
          host: SMTP_HOST,
          port: SMTP_PORT,
          secure: SMTP_SECURE,
          requireTLS: SMTP_PORT === 587 && !SMTP_SECURE,
          auth: { user: SMTP_USER, pass: SMTP_PASS }
        });
    console.log(`✅ SMTP transport configured for ${SMTP_HOST || 'SMTP_URL'}:${SMTP_PORT}.`);
  } catch (err) {
    transporter = null;
    console.error('❌ SMTP configuration is invalid:', err.message);
  }
} else if (RESEND_API_KEY && !RESEND_FROM) {
  console.warn('⚠️ Resend is configured but SMTP_FROM or RESEND_FROM is missing. Set a verified sender address.');
} else if (!RESEND_API_KEY) {
  console.warn('⚠️ SMTP is not configured. Email delivery is disabled.');
}

async function sendEmail({ to, subject, html, text, bcc, throwOnError = false }) {
  if (!to) {
    console.warn('⚠️ Email not sent because no recipient was provided.');
    if (throwOnError) throw new Error('No email recipient was provided.');
    return false;
  }

  const plainText = text || htmlToText(html);

  if (RESEND_API_KEY) {
    if (!RESEND_FROM) {
      const reason = 'Resend requires SMTP_FROM or RESEND_FROM to be a verified sender address.';
      console.error('❌', reason);
      if (throwOnError) throw new Error(reason);
      return false;
    }
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: `${SMTP_FROM_NAME} <${RESEND_FROM}>`,
          to: String(to).split(',').map((address) => address.trim()),
          ...(bcc ? { bcc: String(bcc).split(',').map((address) => address.trim()) } : {}),
          subject,
          html: wrapEmailHtml({ subject, html, text: plainText }),
          text: plainText
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const reason = `Resend rejected the email (${response.status}): ${result.message || result.name || 'Provider rejected request'}`;
        console.error('❌', reason);
        if (throwOnError) throw new Error(reason);
        return false;
      }
      console.log(`✅ Email sent to ${to} (${result.id || 'Resend'})`);
      return true;
    } catch (err) {
      console.error('❌ Resend email request failed:', err.message);
      if (throwOnError) throw err;
      return false;
    }
  }

  if (!transporter) {
    console.warn(`⚠️ Email not sent to ${to || 'unknown'} because SMTP is not configured.`);
    if (throwOnError) throw new Error('SMTP is not configured.');
    return false;
  }

  try {
    const mailOptions = {
      to,
      subject,
      html: wrapEmailHtml({ subject, html, text: plainText }),
      text: plainText
    };

    if (bcc) {
      mailOptions.bcc = bcc;
    }

    if (SMTP_FROM) {
      mailOptions.from = `"${SMTP_FROM_NAME}" <${SMTP_FROM}>`;
    }

    const info = await transporter.sendMail(mailOptions);
    console.log(`✅ Email sent to ${to} (${info.messageId})`);
    return true;
  } catch (err) {
    console.error('❌ Email send failed:', err.message);
    if (err.response) {
      console.error('SMTP response:', err.response);
    }
    if (throwOnError) throw new Error(`SMTP delivery failed: ${err.message}`);
    return false;
  }
}

module.exports = sendEmail;
module.exports.escapeHtml = escapeHtml;
module.exports.resolveEmailConfig = resolveEmailConfig;
