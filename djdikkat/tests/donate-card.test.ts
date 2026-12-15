// New weekly donation card (preview only) — `npm test`. Payload shape per language, server vs DM buttons, and the banner.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.COMMON_PUBLIC_URL = 'https://example.test';
const { buildDonationCard } = await import('../src/ui/donate-card.ts');
const { renderDonateBanner } = await import('../src/ui/donate-banner.ts');

type Button = { custom_id?: string; url?: string; style: number };
const isPng = (b: Buffer) => assert.deepEqual([...b.subarray(1, 4)], [0x50, 0x4e, 0x47]);

function parts(card: Awaited<ReturnType<typeof buildDonationCard>>) {
  const json = card.components[0]!.toJSON() as { components: { type: number; content?: string; components?: Button[] }[] };
  const buttons = json.components.flatMap(c => c.components ?? []);
  const text = json.components.map(c => c.content ?? '').join('\n');
  return { json, buttons, text };
}

for (const locale of ['en', 'tr'] as const) {
  test(`card (${locale}): server copy has donate link, addresses button, panel and remove`, async () => {
    const card = await buildDonationCard('123456789012345678', locale);
    const { buttons, text } = parts(card);
    const page = locale === 'en' ? 'https://example.test/donate' : 'https://example.test/tr/donate';
    assert.deepEqual(buttons.map(b => b.url ?? b.custom_id), [
      page, 'donate:show', 'https://example.test/dashboard/123456789012345678', 'announce:remove:123456789012345678'
    ]);
    assert.doesNotMatch(text, /donatecard\./, 'every key is translated');
    assert.match(text, /Bitcoin · USDT \(TRC20 \/ BEP20\)/);
    assert.ok(text.length < 4000, 'within the Components V2 text limit');
    assert.equal(card.files[0]!.name, 'donate.png');
    isPng(card.files[0]!.attachment as Buffer);
  });

  test(`card (${locale}): DM copy has only the donate link and the addresses button`, async () => {
    const { buttons } = parts(await buildDonationCard(null, locale));
    assert.deepEqual(buttons.map(b => b.url ?? b.custom_id), [locale === 'en' ? 'https://example.test/donate' : 'https://example.test/tr/donate', 'donate:show']);
  });
}

test('banner renders a PNG at 2x', async () => {
  const png = await renderDonateBanner({ kicker: 'A note', line1: 'Sonsuza dek', line2: 'ücretsiz', tagline: 'Premium yok.', locale: 'tr' });
  isPng(png);
  assert.equal(png.readUInt32BE(16), 2400);
  assert.equal(png.readUInt32BE(20), 1000);
});
