// /donate — `npm test`. The donate page link per language and the reply card, which leaves out networks without an address.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.COMMON_PUBLIC_URL = 'https://example.test';
const { donateUrl } = await import('../src/config.ts');
const { buildDonateReply } = await import('../src/commands/donate.ts');

const cardText = (reply: ReturnType<typeof buildDonateReply>) => JSON.stringify(reply.components[0]!.toJSON());

test('donateUrl: /donate in English, /tr/donate in Turkish', () => {
  assert.equal(donateUrl('en'), 'https://example.test/donate');
  assert.equal(donateUrl('tr'), 'https://example.test/tr/donate');
});

test('reply: only networks with an address, plus the warning and the page button', () => {
  const text = cardText(buildDonateReply('en', { btc: 'bc1qexample', usdtTrc20: '', usdtBep20: '  ' }));
  assert.match(text, /Bitcoin \(BTC\)/);
  assert.match(text, /bc1qexample/);
  assert.doesNotMatch(text, /TRC20|BEP20/);
  assert.match(text, /Send only on the network shown/);
  assert.match(text, /https:\/\/example\.test\/donate/);
});

test('reply: no addresses still shows the donate page button, in the user language', () => {
  const text = cardText(buildDonateReply('tr', { btc: '', usdtTrc20: '', usdtBep20: '' }));
  assert.doesNotMatch(text, /Bitcoin|USDT|Yalnızca gösterilen ağdan/);
  assert.match(text, /Bağış sayfasını aç/);
  assert.match(text, /https:\/\/example\.test\/tr\/donate/);
});
