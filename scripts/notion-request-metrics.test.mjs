import assert from 'node:assert/strict';
import test from 'node:test';
import { safeRequestMetrics } from './notion-request-metrics.mjs';
import { requestCounts } from './skill-consumption-source-observer.mjs';

const event = { event: 'attempt', attempt: 1, kind: 'notion_body', body_kind: 'retained_body', method: 'POST', started_ms: 1, duration_ms: 2, outcome: 'success', request_bytes: 3, response_bytes: 4, http_status: 200, request_id: 'request-1', rate_limit_reason: null, retry_after_seconds: null };
const metrics = trace => ({ trace_enabled: true, total_requests: trace.filter(row => row.event === 'attempt').length, trace, trace_dropped: 0 });

test('shared-client attribution excludes raw paths, payloads and authorization fields', () => {
  const result = safeRequestMetrics(metrics([{ ...event, path: 'PRIVATE_PATH_SENTINEL', content: 'PRIVATE_BODY_SENTINEL', authorization: 'PRIVATE_AUTH_SENTINEL' }]));
  assert.equal(result.complete, true); assert.equal(result.total_requests, 1);
  assert.ok(!/PRIVATE_PATH|PRIVATE_BODY|PRIVATE_AUTH/.test(JSON.stringify(result)));
  assert.equal(result.trace[0].body_kind, 'retained_body');
  assert.equal(result.trace[0].response_bytes, 4);
});

test('an explicitly observed complete empty trace proves zero requests', () => {
  assert.deepEqual(safeRequestMetrics(metrics([])), { trace: [], complete: true, total_requests: 0, trace_dropped: 0 });
  const rows = [{ kind: 'cli', phase: 'started', requestId: 'empty' }, { kind: 'metrics', phase: 'metrics', observed: true, complete: true, total_requests: 0, requestId: 'empty' }];
  assert.equal(requestCounts(rows).notion, 0); assert.equal(requestCounts(rows).complete, true);
});

test('missing, malformed or truncated evidence cannot prove a zero-request result', () => {
  assert.equal(safeRequestMetrics(undefined), undefined);
  assert.equal(safeRequestMetrics({ ...metrics([]), trace_enabled: false }), undefined);
  assert.equal(safeRequestMetrics({ ...metrics([event]), trace_dropped: 1 }).complete, false);
  assert.equal(safeRequestMetrics({ ...metrics([event]), total_requests: 2 }).complete, false);
  assert.equal(safeRequestMetrics(metrics([event, event])).complete, false);
  assert.equal(safeRequestMetrics({ ...metrics([]), trace: [null] }), undefined);
  assert.equal(safeRequestMetrics(metrics(Array(10001).fill(event))), undefined);
  assert.equal(requestCounts([{ kind: 'cli', phase: 'started', requestId: 'missing' }]).complete, false);
});
