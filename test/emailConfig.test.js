const test = require('node:test');
const assert = require('node:assert/strict');
const sendEmail = require('../utils/email');

const { resolveEmailConfig } = sendEmail;

test('infers secure SMTP defaults from common email providers', () => {
  const gmail = resolveEmailConfig({ SMTP_USER: 'sender@gmail.com' });
  const yahoo = resolveEmailConfig({ SMTP_USER: 'sender@yahoo.com' });
  const office = resolveEmailConfig({ SMTP_USER: 'sender@office365.com' });

  assert.deepEqual([gmail.smtpHost, gmail.smtpPort, gmail.smtpSecure], ['smtp.gmail.com', 587, false]);
  assert.deepEqual([yahoo.smtpHost, yahoo.smtpPort, yahoo.smtpSecure], ['smtp.mail.yahoo.com', 465, true]);
  assert.deepEqual([office.smtpHost, office.smtpPort, office.smtpSecure], ['smtp.office365.com', 587, false]);
});

test('explicit SMTP host, port, and security settings override inferred defaults', () => {
  const config = resolveEmailConfig({
    SMTP_USER: 'sender@gmail.com',
    SMTP_HOST: 'smtp.example.net',
    SMTP_PORT: '2525',
    SMTP_SECURE: 'yes',
    SMTP_FROM: 'verified@example.net',
    SMTP_FROM_NAME: 'MickeyPanel'
  });

  assert.equal(config.smtpHost, 'smtp.example.net');
  assert.equal(config.smtpPort, 2525);
  assert.equal(config.smtpSecure, true);
  assert.equal(config.smtpFrom, 'verified@example.net');
  assert.equal(config.resendFrom, 'verified@example.net');
});

test('fills safe app branding and sender defaults without exposing credentials', () => {
  const config = resolveEmailConfig({ SMTP_USER: 'sender@example.org', VERCEL_URL: 'mickey-preview.vercel.app' });

  assert.equal(config.smtpFrom, 'sender@example.org');
  assert.equal(config.smtpFromName, 'MickeyPanel');
  assert.equal(config.appUrl, 'https://mickey-preview.vercel.app');
  assert.equal(config.supportEmail, 'sender@example.org');
  assert.equal(config.smtpPass, '');
});

test('uses explicit SMTP URL settings when supplied', () => {
  const config = resolveEmailConfig({ SMTP_URL: 'smtps://mailer%40example.com:app-pass@mail.example.com:465' });

  assert.equal(config.smtpHost, 'mail.example.com');
  assert.equal(config.smtpPort, 465);
  assert.equal(config.smtpSecure, true);
  assert.equal(config.smtpUser, 'mailer@example.com');
  assert.equal(config.smtpPass, 'app-pass');
});
