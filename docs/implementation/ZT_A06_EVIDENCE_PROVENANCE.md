# ZT-A06 — Evidence artifacts and run provenance

**Product outcome:** A snapshot → AST index → deterministic research leads run writes two integrity-checked JSON artifacts: a lead report and a run manifest. A separate CLI command independently checks the artifact SHA-256 chain and rejects modified bytes or mismatched digests.

This is **evidence integrity validation**, not vulnerability verification. The stored lead status remains `suspected` and `not-run`. No AI model call, verification sandbox or executable exploit is claimed.

## Developer demo

```bash
pnpm install
node tools/snapshot-cli.mjs benchmarks/fixtures/leads-demo .local-snapshots
node tools/evidence-cli.mjs .local-snapshots/manifests/<snapshot-digest>.json .local-snapshots
# Copy evidenceManifestSha256 from the output:
node tools/evidence-cli.mjs --verify .local-snapshots <evidenceManifestSha256>
node --test tools/evidence-store.test.mjs
```

The evidence is stored at `.local-snapshots/evidence/objects/<sha256>.json` and is ignored by Git. Re-running the same input and tool version writes the same content-addressed artifact identity. The evidence manifest includes the canonical snapshot digest, AST index digest, lead-report digest, compiler version, ruleset version, lead count, and explicit `modelUsed: false` / `sandboxExecution: false` declarations.

## Current security boundaries

- **Trusted local fixtures only**; not an external user-code ingestion or hostile-content storage boundary.
- File content and run artifacts remain on the local machine; no provider calls are made.
- Object filenames come from calculated SHA-256 digests; reads validate the hash and reject symlinked objects.
- Artifact size capped at 4 MiB; objects written with restrictive file permissions on POSIX.
- Immutable means content-addressed with integrity checks, **not** tamper-proof storage. A local privileged user can delete or corrupt objects; verification then fails.
- The local store directory and its parents must be trusted. Parent-directory replacement races and concurrent partial-object writes are not fully protected.
- Secrets should not be submitted as test fixture content; source paths and metadata may still be sensitive.
- No retention/deletion automation, encryption-at-rest, database authorization or audit logging is implemented at this stage.

## Acceptance criteria

1. Same fixture, indexer version and ruleset yield the same evidence digest.
2. Both artifact types are readable and independently SHA-256 verified.
3. A forged report digest, cross-snapshot link, tampered object, or unauthorized lead status fails closed.
4. Metadata never claims a vulnerable system was verified merely because a static rule matched.
5. Running the CLI produces a persistent evidence artifact, and independent verification returns `verifiedIntegrity: true`.
6. CI executes the six focused tests and the end-to-end trusted-fixture CLI flow.

## Next gate

Before external source or AI execution: typed plan schema, explicit model-data authorization, artifact access control, stronger worker isolation and deterministic verification oracles. The five original product phases remain intact.
