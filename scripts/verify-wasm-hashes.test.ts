import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

const verifier = require('./verify-wasm-hashes.cjs');

describe('sha256Hex', () => {
  it('hashes buffers with the standard sha256 digest', () => {
    expect(verifier.sha256Hex(Buffer.from('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('parseManifest', () => {
  it('normalizes hashes and accepts deployed entries', () => {
    const parsed = verifier.parseManifest({
      artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: 'A'.repeat(64) }],
      deployed: [{ name: 'vault', sha256: 'B'.repeat(64), contractId: 'CVAULT' }],
    });

    expect(parsed.artifacts[0].sha256).toBe('a'.repeat(64));
    expect(parsed.deployed[0]).toMatchObject({ name: 'vault', contractId: 'CVAULT' });
  });

  it('rejects an empty or malformed manifest', () => {
    expect(() => verifier.parseManifest(null)).toThrow('manifest must be a JSON object');
    expect(() => verifier.parseManifest({ artifacts: [] })).toThrow(
      'at least one artifact',
    );
    expect(() =>
      verifier.parseManifest({
        artifacts: [{ name: 'vault', path: 'v.wasm', sha256: 'not-a-hash' }],
      }),
    ).toThrow('invalid sha256');
    expect(() =>
      verifier.parseManifest({
        artifacts: [
          { name: 'vault', path: 'a.wasm', sha256: 'a'.repeat(64) },
          { name: 'vault', path: 'b.wasm', sha256: 'b'.repeat(64) },
        ],
      }),
    ).toThrow('duplicate artifact name');
  });
});

describe('verifyReleaseArtifacts', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-hash-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeArtifact(name: string, contents: string): string {
    const file = path.join(dir, name);
    fs.writeFileSync(file, contents);
    return verifier.hashFile(file);
  }

  it('matches artifacts whose recorded hash is correct', () => {
    const hash = writeArtifact('vault.wasm', 'compiled vault');
    const manifest = {
      artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: hash }],
      deployed: [],
    };

    const results = verifier.verifyReleaseArtifacts(manifest, { baseDir: dir });

    expect(results).toEqual([
      expect.objectContaining({ name: 'vault', status: 'match', actual: hash }),
    ]);
    expect(
      verifier.isVerificationSuccessful({ artifacts: results, deployed: [] }),
    ).toBe(true);
  });

  it('reports a hash mismatch', () => {
    writeArtifact('vault.wasm', 'tampered vault');
    const manifest = {
      artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: 'f'.repeat(64) }],
      deployed: [],
    };

    const results = verifier.verifyReleaseArtifacts(manifest, { baseDir: dir });

    expect(results[0].status).toBe('mismatch');
    expect(results[0].actual).not.toBe(results[0].expected);
    expect(verifier.isVerificationSuccessful({ artifacts: results, deployed: [] })).toBe(false);
  });

  it('reports a missing artifact', () => {
    const manifest = {
      artifacts: [{ name: 'vault', path: 'missing.wasm', sha256: 'a'.repeat(64) }],
      deployed: [],
    };

    const results = verifier.verifyReleaseArtifacts(manifest, { baseDir: dir });

    expect(results[0].status).toBe('missing');
    expect(results[0].actual).toBeNull();
  });

  it('resolves artifacts against an explicit artifacts directory', () => {
    const nested = path.join(dir, 'build');
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, 'vault.wasm'), 'bytes');
    const hash = verifier.hashFile(path.join(nested, 'vault.wasm'));

    const results = verifier.verifyReleaseArtifacts(
      { artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: hash }], deployed: [] },
      { baseDir: dir, artifactsDir: nested },
    );

    expect(results[0].status).toBe('match');
  });
});

describe('verifyDeployedHashes', () => {
  const manifest = {
    artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: 'a'.repeat(64) }],
    deployed: [
      { name: 'vault', sha256: 'a'.repeat(64), contractId: 'CONE' },
      { name: 'engine', sha256: 'b'.repeat(64), contractId: 'CTWO' },
    ],
  };

  it('flags deployed code that differs from the release', () => {
    const results = verifier.verifyDeployedHashes(manifest, [
      { name: 'vault', status: 'match', actual: 'a'.repeat(64) },
    ]);

    expect(results[0]).toMatchObject({ name: 'vault', status: 'match' });
    expect(results[1]).toMatchObject({ name: 'engine', status: 'unreleased' });
  });

  it('detects a deployed hash that does not match the artifact', () => {
    const results = verifier.verifyDeployedHashes(
      {
        artifacts: manifest.artifacts,
        deployed: [{ name: 'vault', sha256: 'c'.repeat(64) }],
      },
      [{ name: 'vault', status: 'match', actual: 'a'.repeat(64) }],
    );

    expect(results[0].status).toBe('mismatch');
  });
});

describe('CLI', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-cli-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(args: string[]): { status: number; stdout: string } {
    try {
      const stdout = execFileSync(
        process.execPath,
        [path.join(__dirname, 'verify-wasm-hashes.cjs'), ...args],
        { encoding: 'utf8' },
      );
      return { status: 0, stdout };
    } catch (error: any) {
      return { status: error.status ?? 1, stdout: String(error.stdout ?? '') };
    }
  }

  it('exits 0 when every hash matches and prints a JSON report', () => {
    fs.writeFileSync(path.join(dir, 'vault.wasm'), 'bytes');
    const hash = verifier.hashFile(path.join(dir, 'vault.wasm'));
    const manifest = path.join(dir, 'manifest.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: hash }],
        deployed: [{ name: 'vault', sha256: hash, contractId: 'CONE' }],
      }),
    );

    const result = run(['--manifest', manifest, '--json']);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).success).toBe(true);
  });

  it('exits 1 on a hash mismatch', () => {
    fs.writeFileSync(path.join(dir, 'vault.wasm'), 'bytes');
    const manifest = path.join(dir, 'manifest.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        artifacts: [{ name: 'vault', path: 'vault.wasm', sha256: 'f'.repeat(64) }],
      }),
    );

    const result = run(['--manifest', manifest]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('MISMATCH');
  });

  it('exits 2 without a manifest', () => {
    expect(run([]).status).toBe(2);
  });
});
