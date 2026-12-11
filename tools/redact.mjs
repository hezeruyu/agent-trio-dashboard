const credentialPatterns = [
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]'],
  [/((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)["']?\s*[:=]\s*["']?)[^\s,;"']{6,}/gi, '$1[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted]'],
];

export function redact(text) {
  return credentialPatterns.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}
