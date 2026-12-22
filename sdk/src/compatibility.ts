/**
 * SDK / deployed contract compatibility check (#413).
 *
 * The SDK is built against one storage schema version. A vault whose stored
 * data is at a different version may decode fields wrongly, so callers should
 * check before they rely on it. `VaultClient.checkCompatibility()` reads the
 * deployed version with `get_storage_version` and passes it here.
 */

/** Storage schema version this SDK build expects. Mirrors STORAGE_VERSION in src/upgrade.rs. */
export const SDK_STORAGE_VERSION = 1;

export type CompatibilityStatus = 'compatible' | 'contract_older' | 'contract_newer' | 'unknown';

export interface CompatibilityReport {
  status: CompatibilityStatus;
  /** Storage version read from the contract, or null if it could not be read. */
  deployedStorageVersion: number | null;
  sdkStorageVersion: number;
  message: string;
}

/**
 * Compare a deployed storage version with the SDK's expected version.
 * Only an exact match is `compatible`. Anything else, including a version that is
 * missing or not a non-negative integer, is reported without throwing.
 */
export function evaluateStorageCompatibility(
  deployed: number | null | undefined,
  sdkVersion: number = SDK_STORAGE_VERSION,
): CompatibilityReport {
  if (deployed === null || deployed === undefined || !Number.isInteger(deployed) || deployed < 0) {
    return {
      status: 'unknown',
      deployedStorageVersion: null,
      sdkStorageVersion: sdkVersion,
      message: 'Deployed storage version could not be read; treat compatibility as unverified.',
    };
  }
  if (deployed === sdkVersion) {
    return {
      status: 'compatible',
      deployedStorageVersion: deployed,
      sdkStorageVersion: sdkVersion,
      message: `Contract storage version ${deployed} matches this SDK.`,
    };
  }
  if (deployed < sdkVersion) {
    return {
      status: 'contract_older',
      deployedStorageVersion: deployed,
      sdkStorageVersion: sdkVersion,
      message: `Contract storage version ${deployed} is older than this SDK expects (${sdkVersion}). Run the contract migration before using this SDK.`,
    };
  }
  return {
    status: 'contract_newer',
    deployedStorageVersion: deployed,
    sdkStorageVersion: sdkVersion,
    message: `Contract storage version ${deployed} is newer than this SDK supports (${sdkVersion}). Upgrade the SDK.`,
  };
}
