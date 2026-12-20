const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLoginMessage, buildPaymentMessage } = require('../services/smsService');

test('login notification includes an account security reminder', () => {
  const message = buildLoginMessage(new Date('2026-12-20T12:30:00Z'));
  assert.match(message, /Akaunti yako imeingia/);
  assert.match(message, /Ikiwa si wewe/);
  assert.ok(message.length <= 160);
});

test('payment messages explain what was purchased for each service', () => {
  const common = { amount: 15000, transactionId: 'TX123' };
  const topup = buildPaymentMessage({ ...common, product: 'Coins top-up', serviceType: 'topup' });
  const server = buildPaymentMessage({ ...common, product: 'Starter Server', serviceType: 'server-package' });
  const script = buildPaymentMessage({ ...common, product: 'Discord Bot Script', serviceType: 'bot-script' });
  const service = buildPaymentMessage({ ...common, product: 'Premium Support', serviceType: 'service' });

  assert.match(topup, /kuongeza salio/);
  assert.match(server, /Server Starter Server iko tayari/);
  assert.match(script, /Pakua kwenye dashibodi/);
  assert.match(service, /huduma Premium Support/);
  for (const message of [topup, server, script, service]) assert.ok(message.length <= 160);
});