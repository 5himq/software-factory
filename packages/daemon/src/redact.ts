/** Credentials recognizable by shape alone. Callers add the values they know about. */
const SHAPES: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bsfrun_[a-f0-9]{64}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bxapp-\d-[A-Za-z0-9-]{16,}/g,
  /\blin_api_[A-Za-z0-9]{20,}/g,
  /\btskey-(?:auth|client|api)-[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9])whsec_[A-Za-z0-9+/]{32,}={0,2}/g,
  /\bAIza[A-Za-z0-9_-]{35}\b/g,
  /\be2b_[A-Za-z0-9_-]{24,}/g,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g,
  /-----BEGIN ([A-Z ]*PRIVATE KEY)-----(?:[A-Za-z0-9+/=\s]|\\[nr])*(?:-----END \1-----)?/g,
];

export function redactCredentials(text: string): string {
  return SHAPES.reduce((out, shape) => out.replace(shape, "[redacted]"), text);
}
