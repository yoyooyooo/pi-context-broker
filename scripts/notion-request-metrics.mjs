// Bounded shared-client attribution; physical HTTP is observed independently.
export function safeRequestMetrics(value) {
  if (!value || value.trace_enabled !== true || !Array.isArray(value.trace) || value.trace.length > 10000 ||
      !Number.isSafeInteger(value.total_requests) || value.total_requests < 0 ||
      !Number.isSafeInteger(value.trace_dropped) || value.trace_dropped < 0) return undefined;
  const finite = number => typeof number === 'number' && Number.isFinite(number) && number >= 0;
  const nullableNumber = number => number === null || finite(number);
  const safeLabel = label => label === null || typeof label === 'string' && /^[A-Za-z0-9_.:/-]{1,160}$/.test(label);
  const safeTarget = value => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) return undefined;
    const uuid = id => typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id);
    const keys = Object.keys(value);
    for (const field of ['page_id', 'block_id']) if (keys.length === 1 && uuid(value[field])) return { [field]: value[field] };
    if (uuid(value.data_source_id) && keys.every(key => ['data_source_id', 'entity_ids'].includes(key))) {
      if (value.entity_ids === undefined) return { data_source_id: value.data_source_id };
      if (Array.isArray(value.entity_ids) && value.entity_ids.length > 0 && value.entity_ids.length <= 100 &&
          value.entity_ids.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id)) &&
          new Set(value.entity_ids).size === value.entity_ids.length)
        return { data_source_id: value.data_source_id, entity_ids: [...value.entity_ids] };
    }
    return undefined;
  };
  const trace = [];
  for (const event of value.trace) {
    if (!event || typeof event !== 'object') return undefined;
    if (event.event === 'wait' && ['queue', 'retry'].includes(event.kind) && finite(event.milliseconds)) {
      trace.push({ event: 'wait', kind: event.kind, milliseconds: event.milliseconds });
    } else if (event.event === 'attempt' && Number.isSafeInteger(event.attempt) && event.attempt > 0 &&
        ['notion_metadata', 'notion_body', 'notion_write', 'provider'].includes(event.kind) &&
        ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD'].includes(event.method) &&
        ['success', 'failure', 'cancelled'].includes(event.outcome) && finite(event.started_ms) && finite(event.duration_ms) &&
        [event.request_bytes, event.response_bytes, event.http_status, event.retry_after_seconds].every(nullableNumber) &&
        [event.request_id, event.rate_limit_reason].every(safeLabel)) {
      const target = safeTarget(event.target);
      if (target === undefined || event.kind === 'provider' && target !== null) return undefined;
      trace.push({ event: 'attempt', attempt: event.attempt, request_kind: event.kind, method: event.method, target,
        body_kind: ['current_body', 'retained_body', 'unclassified_body'].includes(event.body_kind) ? event.body_kind : null,
        started_ms: event.started_ms, duration_ms: event.duration_ms, outcome: event.outcome,
        request_bytes: event.request_bytes, response_bytes: event.response_bytes, http_status: event.http_status,
        request_id: event.request_id, rate_limit_reason: event.rate_limit_reason, retry_after_seconds: event.retry_after_seconds });
    } else return undefined;
  }
  const attempts = trace.filter(event => event.event === 'attempt');
  const complete = value.trace_dropped === 0 && attempts.length === value.total_requests &&
    new Set(attempts.map(event => event.attempt)).size === value.total_requests &&
    attempts.every(event => event.attempt <= value.total_requests);
  return { trace, complete, total_requests: value.total_requests, trace_dropped: value.trace_dropped };
}
