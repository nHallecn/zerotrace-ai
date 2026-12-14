import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { indexSnapshot } from './snapshot-index.mjs';
import { generateResearchLeads } from './research-leads.mjs';
import { recordLeadRun, verifyLeadRun } from './evidence-store.mjs';

const args = process.argv.slice(2);
try {
  if (args.length === 3 && args[0] === '--verify') {
    const [, storeDir, evidenceDigest] = args;
    const result = await verifyLeadRun(resolve(storeDir), evidenceDigest);
    process.stdout.write(
      JSON.stringify(
        {
          verifiedIntegrity: result.verifiedIntegrity,
          verifiedVulnerabilities: result.verifiedVulnerabilities,
          manifestArtifactSha256: evidenceDigest,
          leadCount: result.manifest.result.leadCount,
        },
        null,
        2,
      ) + '\n',
    );
  } else if (args.length === 2 && args[0] !== '--verify') {
    const [manifestPath, storeDir] = args;
    const snapshotManifest = JSON.parse(
      await readFile(resolve(manifestPath), 'utf8'),
    );
    const sourceIndex = await indexSnapshot({
      manifest: snapshotManifest,
      storeDir: resolve(storeDir),
    });
    const leadReport = generateResearchLeads(sourceIndex);
    const evidence = await recordLeadRun({
      storeDir: resolve(storeDir),
      snapshotManifest,
      sourceIndex,
      leadReport,
    });
    process.stdout.write(
      JSON.stringify(
        {
          evidenceManifestSha256: evidence.manifestArtifact.sha256,
          evidenceReportSha256: evidence.reportArtifact.sha256,
          leadCount: leadReport.leads.length,
          verifiedVulnerabilities: false,
          evidenceStore: resolve(storeDir),
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    process.stderr.write(
      'Usage: node tools/evidence-cli.mjs <snapshot-manifest.json> <store-dir>\n' +
        '   or: node tools/evidence-cli.mjs --verify <store-dir> <evidence-manifest-sha256>\n',
    );
    process.exitCode = 2;
  }
} catch (error) {
  process.stderr.write(
    `${error.code ?? 'EVIDENCE_FAILED'}: ${error.message}\n`,
  );
  process.exitCode = 1;
}
