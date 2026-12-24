import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Preparation is deliberately separate from sending.  The second argument is
 * administrator-owned configuration, not caller input:
 *   { organisationId, allowedDirectories, maxBytes? }
 */
export const name = 'minimax_si_prepare_inbox_pdf';

export const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['organisationId', 'pdfPath'],
  properties: {
    organisationId: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', pattern: '^[1-9][0-9]*$' }] },
    pdfPath: { type: 'string', minLength: 1 },
    description: { type: 'string', maxLength: 10000 },
    category: { type: 'string', enum: ['PR', 'IZP', 'Ostalo', 'Neznano'] },
    receivedInvoice: { type: 'boolean' },
  },
};

const CATEGORIES = new Set(['PR', 'IZP', 'Ostalo', 'Neznano']);
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const PDF_MIME = 'application/pdf';
// Official Swagger/docs define AttachmentData only as `string`; they do not
// declare a format or an encoding.  We use the conventional/base64
// interpretation requested for this preparation contract.  Provider-side
// confirmation is still required before a live POST.

function fail(message) {
  throw new TypeError(message);
}

function organisationId(value) {
  if ((typeof value !== 'string' && typeof value !== 'number') ||
      (typeof value === 'string' && !/^[1-9][0-9]*$/.test(value)) ||
      (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 1))) {
    fail('organisationId must be a positive integer');
  }
  return String(value);
}

function contained(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative);
}

function rejectUrl(filePath) {
  // An absolute local path is required.  This also rejects file:, http:, and
  // other URL-like input without ever attempting a network operation.
  if (!path.isAbsolute(filePath) || /^[a-z][a-z\d+.-]*:/i.test(filePath)) {
    fail('pdfPath must be an absolute local path');
  }
}

async function readBoundedPdf(filePath, maxBytes, expected) {
  const handle = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.ino !== expected.ino || before.dev !== expected.dev) fail('PDF changed while it was being prepared');
    if (before.size > maxBytes) fail(`PDF exceeds the ${maxBytes}-byte limit`);
    const buffer = Buffer.allocUnsafe(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (before.size !== offset || after.size !== offset || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      fail('PDF changed while it was being prepared');
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/**
 * Validate and prepare, but never perform the POST.  The returned metadata is
 * computed from the exact bytes placed in AttachmentData, so an approval
 * layer can bind its approval to both digest and byteLength.
 */
export async function prepare(input, administratorConfig = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('input must be an object');
  const allowedInput = new Set(['organisationId', 'pdfPath', 'description', 'category', 'receivedInvoice']);
  if (Object.keys(input).some((key) => !allowedInput.has(key))) fail('input contains an unknown field');
  if (!administratorConfig || typeof administratorConfig !== 'object' || Array.isArray(administratorConfig)) {
    fail('administratorConfig must be an object');
  }

  const requestedOrg = organisationId(input.organisationId);
  if (administratorConfig.organisationId === undefined) fail('administratorConfig.organisationId is required');
  const configuredOrg = organisationId(administratorConfig.organisationId);
  if (requestedOrg !== configuredOrg) fail('organisationId does not match administrator configuration');

  if (!Array.isArray(administratorConfig.allowedDirectories) || administratorConfig.allowedDirectories.length === 0) {
    fail('administratorConfig.allowedDirectories must be a non-empty array');
  }
  const maxBytes = administratorConfig.maxBytes === undefined ? DEFAULT_MAX_BYTES : administratorConfig.maxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > DEFAULT_MAX_BYTES) fail('maxBytes must be a positive safe integer');

  if (typeof input.pdfPath !== 'string' || !input.pdfPath || input.pdfPath.length > 4096) fail('pdfPath must be a nonempty path');
  rejectUrl(input.pdfPath);
  if (!/\.pdf$/i.test(path.basename(input.pdfPath))) fail('pdfPath must have a .pdf extension');

  const roots = [];
  for (const directory of administratorConfig.allowedDirectories) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || /^[a-z][a-z\d+.-]*:/i.test(directory)) {
      fail('allowedDirectories must contain absolute local directories');
    }
    const originalRoot = await lstat(directory);
    if (!originalRoot.isDirectory() || originalRoot.isSymbolicLink()) fail('allowedDirectories must contain real, non-symlink directories');
    const root = await realpath(directory);
    if (root === path.parse(root).root || !(await stat(root)).isDirectory()) fail('allowedDirectories must contain dedicated directories, never a filesystem root');
    roots.push(root);
  }
  const requested = await lstat(input.pdfPath);
  if (requested.isSymbolicLink() || !requested.isFile()) fail('pdfPath must be a regular, non-symlink file');
  const canonicalFile = await realpath(input.pdfPath);
  if (!roots.some((root) => contained(root, canonicalFile))) {
    fail('pdfPath is outside administrator-configured allowed directories');
  }

  const bytes = await readBoundedPdf(canonicalFile, maxBytes, requested);
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') fail('file does not have a PDF signature');

  if (input.description !== undefined &&
      (typeof input.description !== 'string' || input.description.length > 10000)) {
    fail('description must be a string of at most 10000 characters');
  }
  if (input.category !== undefined && !CATEGORIES.has(input.category)) fail('category is not a valid InboxType');
  if (input.receivedInvoice !== undefined && typeof input.receivedInvoice !== 'boolean') {
    fail('receivedInvoice must be boolean');
  }
  if (input.receivedInvoice === true && input.category !== undefined && input.category !== 'PR') {
    fail('receivedInvoice requires category PR');
  }
  const category = input.receivedInvoice === true ? 'PR' : (input.category ?? 'Ostalo');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const filename = path.basename(canonicalFile);
  const body = {
    InboxType: category,
    Attachments: [{
      AttachmentData: bytes.toString('base64'),
      AttachmentFileName: filename,
      AttachmentMimeType: PDF_MIME,
    }],
  };
  if (input.description !== undefined) body.Description = input.description;

  return {
    method: 'POST',
    path: `/api/orgs/${requestedOrg}/inbox`,
    body,
    metadata: {
      filename,
      sha256: digest,
      byteLength: bytes.length,
      mimeType: PDF_MIME,
      organisationId: requestedOrg,
      category,
    },
  };
}

export default { name, schema, prepare };
