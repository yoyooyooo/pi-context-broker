import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** Independent provider-visible byte matching. Keep this function self-contained:
 * the existing natural-task observer embeds it with Function#toString.
 * A plain text expectation proves bytes only. An explicit ref/name also binds
 * those bytes to the same XML envelope or JSON record; it has no raw fallback.
 * nativePath/name selects Pi 1.6's complete native projection from that exact
 * installed file. Its original BOM/frontmatter remains file evidence, not a
 * claim that Pi sends frontmatter to the model.
 * Passive natural-task counts include every delivered JSON string value (for
 * example unchanged CLI main/reference fields). sourceOnly limits positive
 * source witnesses to the protocol's content paths; counts alone are not identity. */
export function providerBodyOccurrences(value, expectedBodies, { sourceOnly = false } = {}) {
  if (typeof sourceOnly !== 'boolean') throw new Error('Invalid provider body observation scope');
  const strings = [];
  const content = item => {
    if (typeof item === 'string') strings.push(item);
    else if (Array.isArray(item)) item.forEach(content);
    else if (item && typeof item === 'object') {
      if ((item.type === undefined || ['text', 'input_text', 'output_text'].includes(item.type)) && typeof item.text === 'string') strings.push(item.text);
      else if (item.type === 'tool_result') content(item.content);
      else if (Array.isArray(item.parts)) content(item.parts);
    }
  };
  const message = item => { content(item?.content); content(item?.parts); if (item?.type === 'function_call_output') content(item.output); };
  for (const key of ['messages', 'contents']) if (Array.isArray(value?.[key])) value[key].forEach(message);
  if (typeof value?.input === 'string') content(value.input); else if (Array.isArray(value?.input)) value.input.forEach(message);
  for (const key of ['system', 'system_instruction', 'systemInstruction', 'instructions', 'systemPrompt']) content(value?.[key]);

  // This is the documented body encoding, independently stated. Never decode
  // arbitrary HTML, normalize whitespace, or retry a second XML decoding pass.
  const xml = text => text.replace(/[&<>]/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
  const attribute = text => text.replace(/[&"<]/gu, character => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;' })[character]);
  const fieldNames = new Set(['content', 'text', 'body', 'records', 'entries', 'value', 'result', 'preparation', 'nodes', 'files', 'output']);
  const bound = (expected, record, encoded = false) => ['ref', 'name'].every(key =>
    expected[key] === undefined || record?.[key] === (encoded ? attribute(expected[key]) : expected[key]));

  // JSON.parse validates the document. This small location walk retains the
  // physical spans of its content values, including escaped UTF-16 code units.
  // Metadata, tool arguments and receipts are never positive body witnesses.
  const jsonContents = (text, strict) => {
    let parsed;
    try { parsed = JSON.parse(text); } catch { return undefined; }
    if (!parsed || typeof parsed !== 'object') return undefined;
    let cursor = 0;
    const found = [];
    const whitespace = () => { while (/\s/u.test(text[cursor] ?? '') && cursor < text.length) cursor++; };
    const token = () => {
      whitespace();
      const match = /^"(?:[^"\\]|\\[\s\S])*"/u.exec(text.slice(cursor));
      if (!match) throw new Error('Invalid JSON string location');
      const start = cursor, raw = match[0]; cursor += raw.length;
      return { value: JSON.parse(raw), start, raw };
    };
    const take = character => { whitespace(); if (text[cursor++] !== character) throw new Error('Invalid JSON location'); };
    const walk = (item, path, parents) => {
      whitespace();
      if (typeof item === 'string') {
        const part = token();
        if (part.value !== item) throw new Error('JSON value changed while locating content');
        if (!path.length || strict && (!['content', 'text', 'body', 'output'].includes(path.at(-1))
          || path.some(key => typeof key !== 'number' && !fieldNames.has(key)))) return;
        const offsets = [0], raw = part.raw.slice(1, -1);
        for (let index = 0; index < raw.length;) { index += raw[index] === '\\' ? raw[index + 1] === 'u' ? 6 : 2 : 1; offsets.push(index); }
        if (offsets.length !== item.length + 1) throw new Error('JSON string offsets do not match');
        const record = parents.findLast(parent => parent && !Array.isArray(parent)
          && (typeof parent.ref === 'string' || typeof parent.name === 'string'));
        found.push({ text: item, record, offset: index => part.start + 1 + offsets[index] });
      } else if (Array.isArray(item)) {
        take('[');
        for (const [index, child] of item.entries()) { if (index) take(','); walk(child, [...path, index], parents); }
        take(']');
      } else if (item && typeof item === 'object') {
        take('{');
        const seen = new Set();
        while (true) {
          whitespace(); if (text[cursor] === '}') { cursor++; break; }
          if (seen.size) take(',');
          const key = token().value;
          if (seen.has(key) || !Object.hasOwn(item, key)) throw new Error('Ambiguous JSON record');
          seen.add(key); take(':'); walk(item[key], [...path, key], [...parents, item]);
        }
        if (seen.size !== Object.keys(item).length) throw new Error('Incomplete JSON record');
      } else {
        const match = /^[^,\]}\s]+/u.exec(text.slice(cursor));
        if (!match || JSON.parse(match[0]) !== item) throw new Error('Invalid JSON primitive location');
        cursor += match[0].length;
      }
    };
    try { walk(parsed, [], []); whitespace(); if (cursor !== text.length) return []; return found; }
    catch { return []; } // Unsupported/ambiguous shapes cannot supply a positive witness.
  };

  return expectedBodies.map(expected => {
    if (!expected || typeof expected.text !== 'string' || !expected.text.length
      || ['ref', 'name'].some(key => expected[key] !== undefined && (typeof expected[key] !== 'string' || !expected[key])))
      throw new Error('A provider body needs nonempty original text and explicit selectors');
    let native;
    if (expected.nativePath !== undefined) {
      if (typeof expected.nativePath !== 'string' || !/^(?:\/|[A-Za-z]:[\\/])/u.test(expected.nativePath)
        || /[\r\n"]/u.test(expected.nativePath) || !expected.name || /[\r\n"]/u.test(expected.name)
        || expected.ref !== undefined) throw new Error('A native body needs its exact absolute path and name');
      let text = expected.text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
      if (text.startsWith('---')) {
        const end = text.indexOf('\n---', 3);
        if (end !== -1) text = text.slice(end + 4);
      }
      text = text.trim();
      if (!text) throw new Error('An empty native body cannot prove source delivery');
      const directory = expected.nativePath.slice(0, Math.max(expected.nativePath.lastIndexOf('/'), expected.nativePath.lastIndexOf('\\'))) || '/';
      native = { text, header: `<skill name="${expected.name}" location="${expected.nativePath}">\nReferences are relative to ${directory}.\n\n` };
    }
    const spans = [];
    const nativeSpans = [];
    const add = (contentIndex, offset, start, end) => spans.push({ contentIndex, start: offset(start), end: offset(end) });
    const visit = (text, contentIndex, offset = index => index, record, depth = 0) => {
      if (depth > 16) return;
      // A raw read may itself document XML/JSON syntax. Exact whole-content
      // equality stays raw; author text is not a host envelope or a JSON schema.
      if (!native && text === expected.text && bound(expected, record)) { add(contentIndex, offset, 0, text.length); return; }
      const json = jsonContents(text, sourceOnly || expected.ref !== undefined || expected.name !== undefined);
      if (json !== undefined) {
        for (const part of json) visit(part.text, contentIndex, index => offset(part.offset(index)), part.record, depth + 1);
        return;
      }
      if (native) {
        const complete = native.header + native.text + '\n</skill>';
        for (let start = text.indexOf(complete); start >= 0; start = text.indexOf(complete, start + complete.length)) {
          const bodyStart = start + native.header.length;
          nativeSpans.push({ contentIndex, start: offset(bodyStart), end: offset(bodyStart + native.text.length) });
        }
        // Count every additional complete projection/original in source content
        // as a duplicate. Only the exact native envelope above is a positive
        // identity witness; a raw copy or another file can never replace it.
        for (const form of new Set([native.text, expected.text, xml(native.text), xml(expected.text)])) {
          for (let start = text.indexOf(form); start >= 0; start = text.indexOf(form, start + form.length))
            add(contentIndex, offset, start, start + form.length);
        }
        return;
      }
      const envelopes = /<context-broker-record((?: [a-z][a-z0-9-]*="[^"]*")*)>\n([\s\S]*?)\n<\/context-broker-record>/dgu;
      for (const envelope of text.matchAll(envelopes)) {
        const attributes = {};
        let header = envelope[1], valid = true;
        while (header.length) {
          const match = /^ ([a-z][a-z0-9-]*)="([^"]*)"/u.exec(header);
          if (!match || Object.hasOwn(attributes, match[1])) { valid = false; break; }
          attributes[match[1]] = match[2]; header = header.slice(match[0].length);
        }
        if (!valid || !attributes.kind || !attributes.name || !bound(expected, attributes, true)) continue;
        const body = /(?:^|\n)<body>\n([\s\S]*)\n<\/body>$/du.exec(envelope[2]);
        if (!body || body[1] !== xml(expected.text)) continue;
        const start = envelope.indices[2][0] + body.indices[1][0];
        add(contentIndex, offset, start, start + body[1].length);
      }
      // An escaped envelope, malformed record, or text in its metadata is not a
      // raw delivery. Only a real, complete body span above can prove XML bytes.
      if (/<context-broker-record\b|&lt;context-broker-record\b/u.test(text)) return;
      if (!bound(expected, record)) return;
      // Native deferred receipts can certify XML spans in their own container
      // (for example <source>). Passive counts must retain those bytes without
      // upgrading the count into a selected-record proof.
      const forms = new Set([expected.text]);
      if (!sourceOnly && expected.ref === undefined && expected.name === undefined) forms.add(xml(expected.text));
      for (const encoded of forms) {
        let start = text.indexOf(encoded);
        while (start >= 0) { add(contentIndex, offset, start, start + encoded.length); start = text.indexOf(encoded, start + encoded.length); }
      }
    };
    strings.forEach((text, contentIndex) => visit(text, contentIndex));
    const unique = [...new Map(spans.map(span => [JSON.stringify(span), span])).values()];
    unique.sort((left, right) => left.contentIndex - right.contentIndex || left.start - right.start || right.end - left.end);
    const disjoint = [];
    for (const span of unique) {
      const prior = disjoint.at(-1);
      if (!prior || prior.contentIndex !== span.contentIndex || span.start >= prior.end) disjoint.push(span);
    }
    return { sha256: expected.sha256, bytes: expected.bytes, occurrences: disjoint.length, spans: disjoint,
      ...(native ? { native_occurrences: new Set(nativeSpans.map(span => JSON.stringify(span))).size } : {}) };
  });
}

const hash = text => createHash('sha256').update(text).digest('hex');
const original = value => {
  const item = typeof value === 'string' ? { text: value } : value;
  assert.ok(item && typeof item.text === 'string' && item.text.length, 'A source oracle needs complete original text');
  if (item.sha256 !== undefined) assert.equal(item.sha256, hash(item.text));
  if (item.bytes !== undefined) assert.equal(item.bytes, Buffer.byteLength(item.text));
  return { ...item, sha256: hash(item.text), bytes: Buffer.byteLength(item.text) };
};
function allStrings(value, result = []) {
  if (typeof value === 'string') { result.push(value); try { const parsed = JSON.parse(value); if (parsed !== value) allStrings(parsed, result); } catch {} }
  else if (value && typeof value === 'object') for (const item of Object.values(value)) allStrings(item, result);
  return result;
}

/** Root/Requires body completeness, independent of manager/SDK success. Present
 * nodes occur once; unbound text expectations form a multiset. All witnesses use
 * distinct physical spans. Absence is deliberately wider:
 * cancelled or retired text must not leak through native entries or metadata. */
export function assertWireSources(body, present, absent = []) {
  assert.ok(Array.isArray(present) && Array.isArray(absent));
  const expected = present.map(original), observed = providerBodyOccurrences(body, expected, { sourceOnly: true }), used = [];
  const overlaps = location => used.some(prior => prior.contentIndex === location.contentIndex
    && prior.start < location.end && location.start < prior.end);
  const claim = location => {
    assert.equal(overlaps(location), false, 'One provider body span cannot prove two selected sources');
    used.push(location);
  };
  // Bound nodes are distinct even when their original bytes are identical.
  for (const [index, item] of expected.entries()) {
    if (item.ref === undefined && item.name === undefined) continue;
    const row = observed[index];
    if (item.nativePath !== undefined) assert.equal(row.native_occurrences, 1, 'Provider wire requires the complete Pi native projection at the selected installed path');
    assert.equal(row.occurrences, 1, 'Provider wire requires exactly one complete original body for the selected record ' + item.sha256);
    claim(row.spans[0]);
  }
  // Legacy callers pass a body multiset, not unique owners. Two equal originals
  // require two distinct occurrences; a body hash must never stand in for identity.
  const unbound = new Map();
  for (const [index, item] of expected.entries()) {
    if (item.ref !== undefined || item.name !== undefined) continue;
    const group = unbound.get(item.text) ?? [];
    group.push(index); unbound.set(item.text, group);
  }
  for (const indices of unbound.values()) {
    const available = observed[indices[0]].spans.filter(location => !overlaps(location));
    assert.equal(available.length, indices.length, 'Provider wire requires the complete original body multiset ' + expected[indices[0]].sha256);
    available.forEach(claim);
  }
  const strings = allStrings(body?.messages ?? body);
  for (const item of absent.map(original)) {
    const xml = item.text.replace(/[&<>]/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
    assert.equal(strings.some(value => value.includes(item.text) || value.includes(xml)), false,
      'Provider wire contains retired/undeclared body ' + item.sha256);
    if (item.nativePath !== undefined) assert.equal(providerBodyOccurrences(body, [item])[0].occurrences, 0,
      'Provider wire contains a retired native projection ' + item.sha256);
  }
  return observed;
}
