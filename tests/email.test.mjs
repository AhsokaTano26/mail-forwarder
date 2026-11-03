import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import worker from '../src/index.ts';

const plainEmail = [
  'From: Alice <alice@example.com>',
  'To: incoming@example.com',
  'Subject: Meeting notes',
  'Date: Tue, 03 Nov 2026 00:30:00 +0000',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Please review the notes.',
].join('\r\n');

function setup(t, { targets = ['first@example.com', 'second@example.com'], send } = {}) {
  const sent = [];
  const logs = [];
  for (const method of ['log', 'info', 'error']) {
    mock.method(console, method, (...args) => logs.push(args.join(' ')));
  }
  // Outbound delivery is the only external boundary; parsing uses real MIME input.
  const network = mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected HTTP request');
  });
  t.after(() => mock.restoreAll());

  const env = {
    FROM_EMAIL: 'forwarder@example.com',
    MAIL_LIST: {
      async get(key) {
        assert.equal(key, 'emails');
        return JSON.stringify(targets);
      },
    },
    MAILER: {
      async send(payload) {
        sent.push(payload);
        if (send) return send(payload);
        return { messageId: `message-${sent.length}` };
      },
    },
  };

  return {
    env, sent, logs,
    async receive(raw = plainEmail) {
      await worker.email({
        to: 'incoming@example.com',
        raw: new Blob([raw]).stream(),
      }, env);
      assert.equal(network.mock.callCount(), 0);
    },
  };
}

test('forwards a separate Cloudflare email to each KV recipient with original metadata', async t => {
  const { receive, sent } = setup(t);
  await receive();

  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map(email => email.to), ['first@example.com', 'second@example.com']);
  for (const email of sent) {
    assert.equal(email.from, 'forwarder@example.com');
    assert.equal(email.subject, '[转发] Meeting notes');
    assert.match(email.text, /Alice <alice@example.com>/);
    assert.match(email.text, /2026\/11\/3 08:30:00/);
    assert.match(email.text, /Please review the notes\./);
    assert.equal(email.html, undefined);
    assert.equal(email.attachments, undefined);
    assert.equal(email.cc, undefined);
    assert.equal(email.bcc, undefined);
  }
});

test('preserves HTML, binary attachments, and inline image Content-ID in Cloudflare format', async t => {
  const { receive, sent } = setup(t, { targets: ['first@example.com'] });
  await receive([
    'From: Alice <alice@example.com>',
    'Subject: Files',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="parts"',
    '',
    '--parts',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Report</p><img src="cid:logo@example.com">',
    '--parts',
    'Content-Type: application/pdf; name="report.pdf"',
    'Content-Disposition: attachment; filename="report.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'AP+AQUI=',
    '--parts',
    'Content-Type: image/png; name="logo.png"',
    'Content-Disposition: inline; filename="logo.png"',
    'Content-ID: <logo@example.com>',
    'Content-Transfer-Encoding: base64',
    '',
    'iVBORw==',
    '--parts--',
  ].join('\r\n'));

  assert.equal(sent.length, 1);
  assert.match(sent[0].html, /原始发件人:.*Alice alice@example.com/);
  assert.match(sent[0].html, /incoming@example.com/);
  assert.match(sent[0].html, /<p>Report<\/p><img src="cid:logo@example.com">/);
  assert.deepEqual(sent[0].attachments, [
    { filename: 'report.pdf', content: 'AP+AQUI=', type: 'application/pdf', disposition: 'attachment' },
    { filename: 'logo.png', content: 'iVBORw==', type: 'image/png', disposition: 'inline', contentId: 'logo@example.com' },
  ]);
});

test('supplies a text body for attachment-only emails as required by Cloudflare', async t => {
  const { receive, sent } = setup(t, { targets: ['first@example.com'] });
  await receive([
    'From: alice@example.com',
    'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename="data.bin"',
    'Content-Transfer-Encoding: base64',
    '',
    'AP8=',
  ].join('\r\n'));

  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, '[转发] 无主题');
  assert.match(sent[0].text, /alice@example.com/);
  assert.equal(sent[0].attachments[0].content, 'AP8=');
});

test('preserves related inline images even when Content-Disposition is absent', async t => {
  const { receive, sent } = setup(t, { targets: ['first@example.com'] });
  await receive([
    'From: alice@example.com',
    'Subject: Embedded image',
    'MIME-Version: 1.0',
    'Content-Type: multipart/related; boundary="related"',
    '',
    '--related',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<img src="cid:logo@example.com">',
    '--related',
    'Content-Type: image/png; name="logo.png"',
    'Content-ID: <logo@example.com>',
    'Content-Transfer-Encoding: base64',
    '',
    'iVBORw==',
    '--related--',
  ].join('\r\n'));

  assert.equal(sent.length, 1);
  assert.match(sent[0].html, /cid:logo@example.com/);
  assert.deepEqual(sent[0].attachments, [
    { filename: 'logo.png', content: 'iVBORw==', type: 'image/png', disposition: 'inline', contentId: 'logo@example.com' },
  ]);
});

test('continues delivery to remaining recipients and logs Cloudflare error codes', async t => {
  const { receive, sent, logs } = setup(t, {
    send: async payload => {
      if (payload.to === 'first@example.com') {
        throw Object.assign(new Error('Recipient rejected'), { code: 'E_DELIVERY_FAILED' });
      }
      return { messageId: 'accepted-second' };
    },
  });
  await receive();

  assert.deepEqual(sent.map(email => email.to), ['first@example.com', 'second@example.com']);
  assert.ok(logs.some(line => line.includes('first@example.com') && line.includes('E_DELIVERY_FAILED')));
  assert.ok(logs.some(line => line.includes('second@example.com') && line.includes('accepted-second')));
});

for (const targets of [[], null, 'first@example.com', [123], ['']]) {
  test(`does not send when the KV recipient list is invalid: ${JSON.stringify(targets)}`, async t => {
    const { receive, sent } = setup(t, { targets });
    await receive();
    assert.equal(sent.length, 0);
  });
}

test('does not send when FROM_EMAIL is missing', async t => {
  const { receive, env, sent } = setup(t);
  delete env.FROM_EMAIL;
  await receive();
  assert.equal(sent.length, 0);
});
