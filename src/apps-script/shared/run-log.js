function syncLogHeaders() {
  return ['recipe', 'started_at', 'finished_at', 'row_count', 'status', 'error'];
}

function syncLogRow(input) {
  return {
    recipe: String(input.recipe ?? ''),
    started_at: String(input.started_at ?? ''),
    finished_at: String(input.finished_at ?? ''),
    row_count: Number(input.row_count ?? 0),
    status: String(input.status ?? ''),
    error: input.error == null || input.error === '' ? '' : String(input.error),
  };
}

function syncLogFromError(payload, finishedAt) {
  const message = payload && payload.execution && payload.execution.error
    ? payload.execution.error.message
    : 'unknown error';
  return syncLogRow({
    recipe: payload && payload.workflow ? payload.workflow.name : '',
    started_at: '',
    finished_at: finishedAt,
    row_count: 0,
    status: 'error',
    error: message || 'unknown error',
  });
}

if (typeof module !== 'undefined') {
  module.exports = { syncLogHeaders, syncLogRow, syncLogFromError };
}
