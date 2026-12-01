#!/usr/bin/env node
/**
 * Verifies deployed Soroban WASM hashes against release artifacts.
 *
 * A release is only trustworthy when the bytes running on chain are the bytes
 * that were reviewed and published. This script hashes the local artifacts and
 * compares them with the hashes recorded for the release, and with the hashes
 * observed for the deployed contracts, so a mismatch fails loudly instead of
 * being discovered after an upgrade.
 *
 * Manifest shape (`--manifest release-wasm.json`):
 *
 *   {
 *     "artifacts": [
 *       {
 *         "name": "yield-vault",
 *         "path": "target/wasm32-unknown-unknown/release/yield_vault.wasm",
 *         "sha256": "<64 hex chars>"
 *       }
 *     ],
 *     "deployed": [
 *       { "name": "yield-vault", "sha256": "<64 hex chars>", "contractId": "C..." }
 *     ]
 *   }
 *
 * `deployed` is optional. Relative artifact paths are resolved against the
 * manifest's directory unless `--artifacts-dir` is given.
 *
 * Usage:
 *   node scripts/verify-wasm-hashes.cjs --manifest release-wasm.json
 *   node scripts/verify-wasm-hashes.cjs --manifest m.json --artifacts-dir build
 *   node scripts/verify-wasm-hashes.cjs --manifest m.json --json
 *
 * Exit code 0 when every artifact matches, 1 on any mismatch/missing artifact
 * or malformed manifest, 2 on invalid CLI usage.
 */

'use strict';

const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** Lowercase hex SHA-256 of a buffer. */
function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Lowercase hex SHA-256 of a file on disk. */
function hashFile(filePath) {
  return sha256Hex(fs.readFileSync(filePath));
}

/** Normalize a recorded hash: trim and lowercase. */
function normalizeHash(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Parse and validate a manifest object.
 *
 * @throws {Error} when the manifest is not an object or records an invalid
 *   artifact entry. A malformed manifest must fail the check, never pass it.
 */
function parseManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest must be a JSON object');
  }
  if (!Array.isArray(raw.artifacts) || raw.artifacts.length === 0) {
    throw new Error('manifest must list at least one artifact');
  }

  const seen = new Set();
  const artifacts = raw.artifacts.map((artifact, index) => {
    if (!artifact || typeof artifact !== 'object') {
      throw new Error(`artifact ${index} must be an object`);
    }
    const name = typeof artifact.name === 'string' ? artifact.name.trim() : '';
    const artifactPath = typeof artifact.path === 'string' ? artifact.path.trim() : '';
    const sha256 = normalizeHash(artifact.sha256);

    if (!name) throw new Error(`artifact ${index} is missing a name`);
    if (!artifactPath) throw new Error(`artifact ${name} is missing a path`);
    if (!SHA256_PATTERN.test(sha256)) {
      throw new Error(`artifact ${name} has an invalid sha256 (expected 64 hex characters)`);
    }
    if (seen.has(name)) throw new Error(`duplicate artifact name: ${name}`);
    seen.add(name);

    return { name, path: artifactPath, sha256 };
  });

  const deployed = Array.isArray(raw.deployed)
    ? raw.deployed.map((entry, index) => {
        if (!entry || typeof entry !== 'object') {
          throw new Error(`deployed entry ${index} must be an object`);
        }
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const sha256 = normalizeHash(entry.sha256);
        if (!name) throw new Error(`deployed entry ${index} is missing a name`);
        if (!SHA256_PATTERN.test(sha256)) {
          throw new Error(`deployed entry ${name} has an invalid sha256`);
        }
        return {
          name,
          sha256,
          contractId: typeof entry.contractId === 'string' ? entry.contractId : undefined,
        };
      })
    : [];

  return { artifacts, deployed };
}

/**
 * Verify that each artifact file on disk hashes to its recorded value.
 *
 * @param {{artifacts: Array<{name: string, path: string, sha256: string}>}} manifest
 * @param {{baseDir?: string, artifactsDir?: string}} [options]
 * @returns {Array<{name: string, status: 'match'|'mismatch'|'missing', expected: string, actual: string|null, path: string}>}
 */
function verifyReleaseArtifacts(manifest, options = {}) {
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : process.cwd();

  return manifest.artifacts.map((artifact) => {
    const resolved = options.artifactsDir
      ? path.resolve(options.artifactsDir, artifact.path)
      : path.resolve(baseDir, artifact.path);

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return {
        name: artifact.name,
        status: 'missing',
        expected: artifact.sha256,
        actual: null,
        path: resolved,
      };
    }

    const actual = hashFile(resolved);
    return {
      name: artifact.name,
      status: actual === artifact.sha256 ? 'match' : 'mismatch',
      expected: artifact.sha256,
      actual,
      path: resolved,
    };
  });
}

/**
 * Compare deployed hashes with the release's artifact hashes.
 *
 * Every deployed entry must name a released artifact whose hash matches. A
 * deployed contract with no release artifact is reported as `unreleased` so a
 * hand-deployed binary cannot pass as a release.
 */
function verifyDeployedHashes(manifest, artifactResults = []) {
  const releasedHashes =
    artifactResults.length > 0
      ? artifactResults.map((result) => [result.name, result.actual ?? result.expected])
      : manifest.artifacts.map((artifact) => [artifact.name, artifact.sha256]);
  const released = new Map(releasedHashes);

  return manifest.deployed.map((entry) => {
    const releasedHash = released.get(entry.name);
    if (releasedHash === undefined) {
      return {
        name: entry.name,
        contractId: entry.contractId,
        status: 'unreleased',
        expected: null,
        actual: entry.sha256,
      };
    }
    return {
      name: entry.name,
      contractId: entry.contractId,
      status: releasedHash === entry.sha256 ? 'match' : 'mismatch',
      expected: releasedHash,
      actual: entry.sha256,
    };
  });
}

/** True when every artifact and deployed check passed. */
function isVerificationSuccessful(report) {
  return (
    report.artifacts.every((result) => result.status === 'match') &&
    report.deployed.every((result) => result.status === 'match')
  );
}

function formatReport(report) {
  const lines = ['WASM hash verification', ''];
  for (const result of report.artifacts) {
    const label =
      result.status === 'match'
        ? 'OK      '
        : result.status === 'missing'
          ? 'MISSING '
          : 'MISMATCH';
    lines.push(`${label} ${result.name}`);
    if (result.status !== 'match') {
      lines.push(`         expected ${result.expected}`);
      lines.push(`         actual   ${result.actual ?? '(file not found)'}`);
      lines.push(`         file     ${result.path}`);
    }
  }
  for (const result of report.deployed) {
    const label = result.status === 'match' ? 'OK      ' : result.status.toUpperCase();
    lines.push(`${label} deployed ${result.name}${result.contractId ? ` (${result.contractId})` : ''}`);
    if (result.status !== 'match') {
      lines.push(`         released ${result.expected ?? '(no release artifact)'}`);
      lines.push(`         on chain ${result.actual}`);
    }
  }
  lines.push('');
  lines.push(isVerificationSuccessful(report) ? 'All hashes match.' : 'Hash verification FAILED.');
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { json: false, manifest: null, artifactsDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      args.json = true;
    } else if (arg === '--manifest') {
      args.manifest = argv[++i];
    } else if (arg === '--artifacts-dir') {
      args.artifactsDir = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }

  if (args.help) {
    console.log(
      'Usage: node scripts/verify-wasm-hashes.cjs --manifest <file> [--artifacts-dir <dir>] [--json]',
    );
    return 0;
  }
  if (!args.manifest) {
    console.error('--manifest <file> is required');
    return 2;
  }

  let manifest;
  try {
    manifest = parseManifest(JSON.parse(fs.readFileSync(args.manifest, 'utf8')));
  } catch (error) {
    console.error(`Invalid manifest: ${error.message}`);
    return 1;
  }

  const artifacts = verifyReleaseArtifacts(manifest, {
    baseDir: path.dirname(path.resolve(args.manifest)),
    artifactsDir: args.artifactsDir ?? undefined,
  });
  const report = {
    manifest: path.resolve(args.manifest),
    artifacts,
    deployed: verifyDeployedHashes(manifest, artifacts),
  };
  const success = isVerificationSuccessful(report);

  if (args.json) {
    console.log(JSON.stringify({ ...report, success }, null, 2));
  } else {
    console.log(formatReport(report));
  }
  return success ? 0 : 1;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  sha256Hex,
  hashFile,
  parseManifest,
  verifyReleaseArtifacts,
  verifyDeployedHashes,
  isVerificationSuccessful,
  formatReport,
  parseArgs,
  main,
};
