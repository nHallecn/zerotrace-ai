import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  recordLeadRun,
  readImmutableJson,
  writeImmutableJson,
  verifyLeadRun,
} from './evidence-store.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
function withDigest(body, field) {
  return { ...body, [field]: hash(JSON.stringify(body)) };
}
function fixture() {
  const snapshotManifest = withDigest(
    {
      schemaVersion: 1,
      sourceKind: 'local-fixture',
      files: [{ path: 'test.ts', sha256: 'a'.repeat(64), size: 9 }],
    },
    'manifestDigest',
  );
  const sourceIndex = withDigest(
    {
      schemaVersion: 1,
      inputManifestDigest: snapshotManifest.manifestDigest,
      indexer: {
        name: 'typescript-ast-only',
        typescriptVersion: '5.9.2',
        resolution: 'disabled',
      },
      sources: [],
      symbols: [],
      imports: [],
      calls: [],
      limitations: [],
    },
    'indexDigest',
  );
  const leadReport = withDigest(
    {
      schemaVersion: 1,
      inputManifestDigest: snapshotManifest.manifestDigest,
      inputIndexDigest: sourceIndex.indexDigest,
      ruleset: {
        id: 'zerotrace-js-syntax',
        version: '1.0.0',
        ruleIds: ['ZT-JS-001'],
      },
      leads: [
        {
          leadId: 'b'.repeat(64),
          status: 'suspected',
          verification: 'not-run',
          evidence: [{ astIndexDigest: sourceIndex.indexDigest }],
        },
      ],
      limitations: [],
    },
    'reportDigest',
  );
  return { snapshotManifest, sourceIndex, leadReport };
}
async function inStore(callback) {
  const storeDir = await mkdtemp(join(tmpdir(), 'zt-evidence-'));
  try {
    return await callback(storeDir);
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
}
test('produces independently readable, reproducible evidence with matching source chains', async () =>
  inStore(async (storeDir) => {
    const input = fixture();
    const first = await recordLeadRun({ storeDir, ...input });
    const second = await recordLeadRun({ storeDir, ...input });
    assert.deepEqual(first, second);
    const verified = await verifyLeadRun(
      storeDir,
      first.manifestArtifact.sha256,
    );
    assert.equal(verified.verifiedIntegrity, true);
    assert.equal(verified.verifiedVulnerabilities, false);
    assert.equal(verified.report.leads.length, 1);
  }));
test('detects report digest forging', async () =>
  inStore(async (storeDir) => {
    const input = fixture();
    input.leadReport.leads[0].status = 'verified';
    await assert.rejects(recordLeadRun({ storeDir, ...input }), {
      code: 'DIGEST_MISMATCH',
    });
  }));
test('rejects documents from different source index', async () =>
  inStore(async (storeDir) => {
    const input = fixture();
    input.leadReport = withDigest(
      {
        ...input.leadReport,
        inputIndexDigest: '0'.repeat(64),
        reportDigest: undefined,
      },
      'reportDigest',
    );
    delete input.leadReport.reportDigest;
    input.leadReport = withDigest(input.leadReport, 'reportDigest');
    await assert.rejects(recordLeadRun({ storeDir, ...input }), {
      code: 'SOURCE_MISMATCH',
    });
  }));
test('detects tampering after writing immutable artifact', async () =>
  inStore(async (storeDir) => {
    const record = await writeImmutableJson(storeDir, { foo: 'bar' });
    const path = join(storeDir, record.relativePath);
    await writeFile(path, '{"foo":"tampered"}\n');
    await assert.rejects(readImmutableJson(storeDir, record.sha256), {
      code: 'ARTIFACT_TAMPERED',
    });
  }));
test('rejects symlink replacement and invalid read digest', async () =>
  inStore(async (storeDir) => {
    const record = await writeImmutableJson(storeDir, { foo: 'bar' });
    const path = join(storeDir, record.relativePath);
    const bytes = await readFile(path);
    await rm(path);
    const target = join(storeDir, 'other.json');
    await writeFile(target, bytes);
    await symlink(target, path);
    await assert.rejects(
      readImmutableJson(storeDir, record.sha256),
      (e) => e.code === 'ELOOP',
    );
    await assert.rejects(readImmutableJson(storeDir, '../../outside'), {
      code: 'INVALID_DIGEST',
    });
  }));
test('inconclusive or mislabelled lead cannot claim verification', async () =>
  inStore(async (storeDir) => {
    const input = fixture();
    input.leadReport = withDigest(
      {
        ...Object.fromEntries(
          Object.entries(input.leadReport).filter(
            ([k]) => k !== 'reportDigest',
          ),
        ),
        leads: [{ ...input.leadReport.leads[0], verification: 'verified' }],
      },
      'reportDigest',
    );
    await assert.rejects(recordLeadRun({ storeDir, ...input }), {
      code: 'INVALID_INPUT',
    });
  }));
