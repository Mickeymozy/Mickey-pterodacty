const sendEmail = require('../../utils/email');

module.exports = async function sendVerificationEmail(email, code) {
  if (!email || !code) {
    throw new Error('Email and verification code are required.');
  }

  return sendEmail({
    to: email,
    subject: 'Thibitisha email yako ya LeoNodes',
    html: `
      <p style="margin:0 0 8px; color:#506466;">Usajili wa akaunti ya LeoNodes</p>
      <h1 style="margin:0 0 18px; color:#173638; font-size:26px;">Thibitisha anwani yako ya barua pepe</h1>
      <p style="margin:0 0 18px;">Msimbo wako wa kuthibitisha email ni:</p>
      <div style="margin:0 0 20px; padding:18px; border:1px solid #b9ded8; border-radius:12px; background:#effaf8; color:#0f766e; font-size:32px; font-weight:700; letter-spacing:8px; text-align:center;">${code}</div>
      <p style="margin:0 0 16px; color:#506466;">Msimbo huu utaisha baada ya <strong>dakika 5</strong>. Usiushiriki na mtu mwingine.</p>
      <p style="margin:0; color:#718083; font-size:13px;">Ikiwa hukuomba kufungua akaunti, puuza ujumbe huu. Timu ya LeoNodes haitakuomba msimbo wako.</p>
    `,
    text: `Thibitisha anwani yako ya barua pepe ya LeoNodes kwa kutumia msimbo huu: ${code}. Msimbo utaisha baada ya dakika 5. Usiushiriki na mtu mwingine. Ikiwa hukuomba kufungua akaunti, puuza ujumbe huu.`
  });
};
