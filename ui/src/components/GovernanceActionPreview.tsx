import React, { useMemo } from 'react';
import {
  previewGovernanceAction,
  type CallData,
  type GovernanceActionPreview as GovernanceActionPreviewModel,
  type GovernanceProposal,
  type ProtocolParameters,
} from '../../../sdk/src/governance';

interface GovernanceActionPreviewProps {
  proposal: GovernanceProposal;
  /** Current protocol parameters used as the "before" values. */
  protocolParameters: ProtocolParameters | null;
  /** Displayed when the parameters could not be read. */
  parameterError?: string | null;
}

function parametersAsRecord(parameters: ProtocolParameters | null): Record<string, unknown> {
  if (!parameters) return {};
  return {
    performanceFee: parameters.performanceFee,
    withdrawalFee: parameters.withdrawalFee,
    rebalanceThreshold: parameters.rebalanceThreshold,
    insuranceReserveTarget: parameters.insuranceReserveTarget,
  };
}

/**
 * Preview the parameter values a governance proposal would change.
 *
 * Each call in the proposal is previewed independently so one malformed entry
 * cannot hide the rest; a call that cannot be parsed is reported inline. When
 * the current parameters have not loaded yet, values are shown as unknown
 * rather than guessed.
 */
export function GovernanceActionPreview({
  proposal,
  protocolParameters,
  parameterError,
}: GovernanceActionPreviewProps) {
  const previews = useMemo(() => {
    const current = parametersAsRecord(protocolParameters);
    return (proposal.callData ?? []).map(
      (call: CallData): GovernanceActionPreviewModel | { error: string; call: CallData } => {
        try {
          return previewGovernanceAction(call, current);
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : String(error),
            call,
          };
        }
      },
    );
  }, [proposal.callData, protocolParameters]);

  const hasParameterCall = previews.some(
    (preview) => !('error' in preview) && preview.parameterChanges.length > 0,
  );

  if (!hasParameterCall) {
    return (
      <section
        aria-labelledby={`governance-preview-${proposal.id}`}
        className="rounded-lg border border-gray-200 bg-white p-4"
      >
        <h3
          id={`governance-preview-${proposal.id}`}
          className="text-sm font-semibold text-gray-900"
        >
          Action preview
        </h3>
        <p className="mt-1 text-xs text-gray-600">
          This proposal does not change any known protocol parameter.
        </p>
        {previews.some((preview) => 'error' in preview) && (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-700">
            {previews.map((preview, index) =>
              'error' in preview ? (
                <li key={index}>
                  {preview.call.functionName || 'Unknown call'}: {preview.error}
                </li>
              ) : null,
            )}
          </ul>
        )}
      </section>
    );
  }

  return (
    <section
      aria-labelledby={`governance-preview-${proposal.id}`}
      className="rounded-lg border border-gray-200 bg-white p-4"
    >
      <h3
        id={`governance-preview-${proposal.id}`}
        className="text-sm font-semibold text-gray-900"
      >
        Action preview
      </h3>
      <p className="mt-1 text-xs text-gray-600">
        Values below would be applied if this proposal executes.
      </p>

      {parameterError && (
        <p className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800" role="alert">
          Current parameter values unavailable: {parameterError}
        </p>
      )}

      <div className="mt-3 space-y-4">
        {previews.map((preview, index) =>
          'error' in preview ? (
            <p key={index} className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700" role="alert">
              {preview.call.functionName || 'Unknown call'}: {preview.error}
            </p>
          ) : (
            <div key={`${preview.functionName}-${index}`}>
              <p className="text-xs font-medium text-gray-700">
                {preview.functionName}
              </p>
              {preview.parameterChanges.length > 0 ? (
                <table className="mt-1 w-full text-left text-xs">
                  <caption className="sr-only">
                    Parameter changes proposed by {preview.functionName}
                  </caption>
                  <thead className="text-gray-500">
                    <tr>
                      <th scope="col" className="py-1 pr-2 font-medium">Parameter</th>
                      <th scope="col" className="py-1 pr-2 font-medium">Current</th>
                      <th scope="col" className="py-1 font-medium">Proposed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {preview.parameterChanges.map((change) => (
                      <tr key={change.name}>
                        <th scope="row" className="py-1 pr-2 font-medium text-gray-800">
                          {change.name}
                        </th>
                        <td className="py-1 pr-2 text-gray-600">
                          {change.currentValue ?? 'Unknown'}
                        </td>
                        <td
                          className={`py-1 font-medium ${
                            change.changed ? 'text-purple-700' : 'text-gray-500'
                          }`}
                        >
                          {change.proposedValue}
                          {!change.changed && (
                            <span className="ml-1 text-gray-500">(unchanged)</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="mt-1 text-xs text-gray-500">No parameter values in this call.</p>
              )}
              {preview.warnings.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-amber-700">
                  {preview.warnings.map((warning, warningIndex) => (
                    <li key={warningIndex}>{warning}</li>
                  ))}
                </ul>
              )}
            </div>
          ),
        )}
      </div>
    </section>
  );
}

export default GovernanceActionPreview;
