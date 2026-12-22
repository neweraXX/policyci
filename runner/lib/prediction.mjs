/** Commit whose code holds the predicted labels. Evidence without it is refused. */
export function predictionCommit(env = process.env) {
  const commit = env.POLICYCI_PREDICTION_COMMIT || '';
  if (!/^[0-9a-f]{7,40}$/.test(commit) || /^0+$/.test(commit)) {
    throw new Error('POLICYCI_PREDICTION_COMMIT must be the committed git hash holding the predictions; commit runner/ first, then run through scripts/noderun.sh');
  }
  return commit;
}
