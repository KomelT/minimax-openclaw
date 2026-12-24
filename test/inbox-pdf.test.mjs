import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { name, schema, prepare } from '../lib/inbox-pdf.mjs';

const pdf = Buffer.from('%PDF-1.7\nunit test bytes\n%%EOF\n');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'minimax-inbox-pdf-'));
  const allowed = path.join(root, 'allowed');
  await mkdir(allowed);
  const file = path.join(allowed, 'račun.pdf');
  await writeFile(file, pdf);
  return { root, allowed, file };
}

test('exports a preparation contract and produces the exact base64 payload offline', async () => {
  assert.equal(name, 'minimax_si_prepare_inbox_pdf');
  assert.deepEqual(schema.required, ['organisationId', 'pdfPath']);
  const f = await fixture();
  try {
    const result = await prepare({
      organisationId: '123',
      pdfPath: f.file,
      description: 'test',
      receivedInvoice: true,
    }, { organisationId: '123', allowedDirectories: [f.allowed] });
    assert.equal(result.method, 'POST');
    assert.equal(result.path, '/api/orgs/123/inbox');
    assert.equal(result.body.InboxType, 'PR');
    assert.equal(result.body.Description, 'test');
    assert.equal(result.body.Attachments[0].AttachmentData, pdf.toString('base64'));
    assert.equal(result.body.Attachments[0].AttachmentFileName, 'račun.pdf');
    assert.equal(result.body.Attachments[0].AttachmentMimeType, 'application/pdf');
    assert.deepEqual(result.metadata, {
      filename: 'račun.pdf',
      sha256: createHash('sha256').update(pdf).digest('hex'),
      byteLength: pdf.length,
      mimeType: 'application/pdf',
      organisationId: '123',
      category: 'PR',
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('defaults to Ostalo and denies missing or mismatched administrator configuration', async () => {
  const f = await fixture();
  try {
    const result = await prepare({ organisationId: 123, pdfPath: f.file }, {
      organisationId: 123, allowedDirectories: [f.allowed],
    });
    assert.equal(result.body.InboxType, 'Ostalo');
    await assert.rejects(() => prepare({ organisationId: 124, pdfPath: f.file }, {
      organisationId: 123, allowedDirectories: [f.allowed],
    }), /does not match/);
    await assert.rejects(() => prepare({ organisationId: 123, pdfPath: f.file }, {
      organisationId: 123, allowedDirectories: [],
    }), /non-empty/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('denies URLs, escapes, symlinks, non-PDFs and invalid categories without network or writes', async () => {
  const f = await fixture();
  const outside = path.join(f.root, 'outside.pdf');
  try {
    await writeFile(outside, pdf);
    await symlink(outside, path.join(f.allowed, 'link.pdf'));
    const config = { organisationId: '123', allowedDirectories: [f.allowed] };
    for (const pdfPath of ['https://example.test/a.pdf', path.join(f.root, 'outside.pdf'), path.join(f.allowed, 'link.pdf')]) {
      await assert.rejects(() => prepare({ organisationId: '123', pdfPath }, config));
    }
    const bad = path.join(f.allowed, 'bad.pdf');
    await writeFile(bad, 'not a pdf');
    await assert.rejects(() => prepare({ organisationId: '123', pdfPath: bad }, config), /signature/);
    await assert.rejects(() => prepare({ organisationId: '123', pdfPath: f.file, category: 'received invoice' }, config), /valid InboxType/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('rejects filesystem roots and staging directory symlinks', async () => {
  const f = await fixture();
  try {
    const alias = path.join(f.root, 'alias-root');
    const root = path.parse(f.root).root;
    await symlink(root, alias);
    for (const allowedDirectories of [[alias], [root]]) {
      await assert.rejects(() => prepare({ organisationId: 7, pdfPath: f.file }, { organisationId: 7, allowedDirectories }), /staging|directories|symlink/);
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
