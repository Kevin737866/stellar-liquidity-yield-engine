import type { Keypair, SorobanRpc } from 'stellar-sdk';
import { checkRpcHealth, type RpcHealthCheckOptions } from './utils/transaction';
import type { TransactionSigner } from './types';

export interface KeeperReadinessOptions {
  /** Maximum time allowed for the RPC health probe. Defaults to 5 seconds. */
  rpcHealthCheck?: RpcHealthCheckOptions;
  /** Skip the network probe when only local configuration should be inspected. */
  skipRpcCheck?: boolean;
}

export interface KeeperReadinessReport {
  ready: boolean;
  checkedAt: number;
  rpc: {
    configured: boolean;
    healthy: boolean;
    endpoint: string;
    latencyMs?: number;
    error?: string;
  };
  signer: {
    configured: boolean;
    publicKey?: string;
    error?: string;
  };
}

export type KeeperSigner = Keypair | TransactionSigner;

function signerPublicKey(signer: KeeperSigner): Promise<string> {
  if (typeof (signer as TransactionSigner).getPublicKey === 'function') {
    return Promise.resolve((signer as TransactionSigner).getPublicKey());
  }
  return Promise.resolve((signer as Keypair).publicKey());
}

/**
 * Check the local RPC and signer prerequisites needed by a keeper.
 *
 * This deliberately returns a report instead of throwing: health endpoints can
 * use it directly, and operators get both the failing component and its error.
 */
export async function getKeeperReadiness(
  server: Pick<SorobanRpc.Server, 'getHealth' | 'serverURL'>,
  signer?: KeeperSigner,
  options: KeeperReadinessOptions = {},
): Promise<KeeperReadinessReport> {
  const checkedAt = Date.now();
  const endpoint = server.serverURL.toString();
  const rpc = {
    configured: endpoint.length > 0,
    healthy: false,
    endpoint,
  } as KeeperReadinessReport['rpc'];

  if (!rpc.configured) {
    rpc.error = 'Soroban RPC endpoint is not configured';
  } else if (options.skipRpcCheck) {
    rpc.healthy = true;
  } else {
    try {
      const health = await checkRpcHealth(server, options.rpcHealthCheck);
      rpc.healthy = true;
      rpc.latencyMs = health.latencyMs;
    } catch (error) {
      rpc.error = error instanceof Error ? error.message : String(error);
    }
  }

  const signerReport = {
    configured: Boolean(signer),
  } as KeeperReadinessReport['signer'];
  if (!signer) {
    signerReport.error = 'Keeper signer is not configured';
  } else {
    try {
      const publicKey = await signerPublicKey(signer);
      if (!publicKey || publicKey.trim().length === 0) {
        signerReport.error = 'Keeper signer returned an empty public key';
      } else {
        signerReport.publicKey = publicKey;
      }
    } catch (error) {
      signerReport.error = `Keeper signer is unusable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  return {
    ready: rpc.configured && rpc.healthy && signerReport.configured && !signerReport.error,
    checkedAt,
    rpc,
    signer: signerReport,
  };
}
