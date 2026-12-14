import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const isDigest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const utf8 = (value) => Buffer.from(JSON.stringify(value) + '\n');

export class EvidenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EvidenceError';
    this.code = code;
  }
}
function assert(condition, code, message) {
  if (!condition) throw new EvidenceError(code, message);
}
function verifyDigestField(document, field, expected) {
  assert(
    document && typeof document === 'object' && isDigest(document[field]),
    'INVALID_INPUT',
    `Invalid ${field}`,
  );
  const { [field]: actual, ...body } = document;
  assert(
    digest(JSON.stringify(body)) === actual,
    'DIGEST_MISMATCH',
    `${field} does not match content`,
  );
  if (expected)
    assert(
      actual === expected,
      'SOURCE_MISMATCH',
      `${field} differs from expected source`,
    );
  return actual;
}

// Evidence is a local, trusted-fixture content-addressed store, not a hardened hostile-input boundary.
export async function writeImmutableJson(storeDir, value) {
  assert(
    typeof storeDir === 'string' && storeDir.length > 0,
    'INVALID_STORE',
    'Store directory is required',
  );
  const bytes = utf8(value);
  assert(
    bytes.length <= 4 * 1024 * 1024,
    'ARTIFACT_LIMIT',
    'Evidence artifact exceeds 4 MiB',
  );
  const artifactDigest = digest(bytes);
  const directory = join(resolve(storeDir), 'evidence', 'objects');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, `${artifactDigest}.json`);
  let handle;
  try {
    handle = await open(
      target,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(bytes);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  } finally {
    await handle?.close();
  }
  await readImmutableJson(storeDir, artifactDigest);
  return {
    sha256: artifactDigest,
    relativePath: `evidence/objects/${artifactDigest}.json`,
    bytes: bytes.length,
  };
}

export async function readImmutableJson(storeDir, artifactDigest) {
  assert(
    typeof storeDir === 'string' && storeDir.length > 0,
    'INVALID_STORE',
    'Store directory is required',
  );
  assert(isDigest(artifactDigest), 'INVALID_DIGEST', 'Expected SHA-256 digest');
  const target = join(
    resolve(storeDir),
    'evidence',
    'objects',
    `${artifactDigest}.json`,
  );
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes;
  try {
    const info = await handle.stat();
    assert(
      info.isFile() && info.nlink === 1 && info.size <= 4 * 1024 * 1024,
      'INVALID_ARTIFACT',
      'Unsafe evidence artifact',
    );
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  assert(
    digest(bytes) === artifactDigest,
    'ARTIFACT_TAMPERED',
    'Stored evidence does not match its digest',
  );
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new EvidenceError(
      'INVALID_ARTIFACT',
      'Stored artifact is not valid JSON',
    );
  }
}

/** Record actual source, tool and ruleset provenance without claiming runtime verification. */
export async function recordLeadRun({
  storeDir,
  snapshotManifest,
  sourceIndex,
  leadReport,
}) {
  assert(
    snapshotManifest?.schemaVersion === 1 &&
      sourceIndex?.schemaVersion === 1 &&
      leadReport?.schemaVersion === 1,
    'INVALID_INPUT',
    'Expected version 1 snapshot, index and lead report',
  );
  verifyDigestField(snapshotManifest, 'manifestDigest');
  verifyDigestField(sourceIndex, 'indexDigest');
  verifyDigestField(leadReport, 'reportDigest');
  assert(
    snapshotManifest.manifestDigest === sourceIndex.inputManifestDigest &&
      sourceIndex.indexDigest === leadReport.inputIndexDigest &&
      snapshotManifest.manifestDigest === leadReport.inputManifestDigest,
    'SOURCE_MISMATCH',
    'Evidence documents refer to different inputs',
  );
  assert(
    Array.isArray(leadReport.leads) &&
      leadReport.leads.every(
        (lead) =>
          isDigest(lead.leadId) &&
          lead.status === 'suspected' &&
          lead.verification === 'not-run' &&
          Array.isArray(lead.evidence) &&
          lead.evidence.every(
            (e) => e.astIndexDigest === sourceIndex.indexDigest,
          ),
      ),
    'INVALID_INPUT',
    'Leads must be unverified and tied to the source index',
  );
  assert(
    typeof sourceIndex.indexer?.typescriptVersion === 'string' &&
      typeof leadReport.ruleset?.version === 'string',
    'INVALID_INPUT',
    'Missing tool version information',
  );
  const reportArtifact = await writeImmutableJson(storeDir, leadReport);
  const manifest = {
    schemaVersion: 1,
    runKind: 'static-rule-lead-generation',
    sourceKind: 'local-fixture',
    snapshotDigest: snapshotManifest.manifestDigest,
    sourceIndexDigest: sourceIndex.indexDigest,
    leadReportDigest: leadReport.reportDigest,
    tools: { indexer: sourceIndex.indexer, ruleset: leadReport.ruleset },
    execution: {
      modelUsed: false,
      sandboxExecution: false,
      networkCalls: false,
    },
    result: {
      leadCount: leadReport.leads.length,
      verificationStatus: 'not-run',
      leadReportArtifactSha256: reportArtifact.sha256,
    },
    restrictions: [
      'trusted-local-fixtures-only',
      'no-source-execution',
      'no-vulnerability-confirmation',
    ],
  };
  const manifestArtifact = await writeImmutableJson(storeDir, manifest);
  return { manifest, manifestArtifact, reportArtifact };
}

export async function verifyLeadRun(storeDir, manifestArtifactSha256) {
  const manifest = await readImmutableJson(storeDir, manifestArtifactSha256);
  assert(
    manifest?.schemaVersion === 1 &&
      manifest.runKind === 'static-rule-lead-generation' &&
      isDigest(manifest.snapshotDigest) &&
      isDigest(manifest.sourceIndexDigest) &&
      isDigest(manifest.result?.leadReportArtifactSha256),
    'INVALID_MANIFEST',
    'Invalid run manifest',
  );
  const report = await readImmutableJson(
    storeDir,
    manifest.result.leadReportArtifactSha256,
  );
  verifyDigestField(report, 'reportDigest', manifest.leadReportDigest);
  assert(
    report.inputManifestDigest === manifest.snapshotDigest &&
      report.inputIndexDigest === manifest.sourceIndexDigest,
    'SOURCE_MISMATCH',
    'Report provenance differs from run manifest',
  );
  assert(
    report.leads.length === manifest.result.leadCount,
    'SOURCE_MISMATCH',
    'Lead count differs from manifest',
  );
  return {
    verifiedIntegrity: true,
    verifiedVulnerabilities: false,
    manifest,
    report,
  };
}
