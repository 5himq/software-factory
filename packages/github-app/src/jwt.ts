import { base64url, base64urlText } from "./random.ts";
import { appError, fail, type GitHubAppError, ok, type Result } from "./result.ts";
import { type Secret, secret } from "./secret.ts";

/**
 * Minimal RS256 App JWT signing over WebCrypto, so this package needs no JOSE
 * dependency. It overlaps with the App JWT in P1-03's GitHub client
 * (`packages/github`); the lead reconciles the two.
 */

export interface AppJwtOptions {
  /** The app's client ID (GitHub recommends it) or its numeric App ID. */
  readonly issuer: string | number;
  readonly privateKey: Secret;
  /** Epoch milliseconds. Default `Date.now()`. */
  readonly now?: number;
  /** Lifetime in seconds, at most 600. Default 540. */
  readonly lifetimeSeconds?: number;
}

/**
 * Signs a JWT for the App-level endpoints. `iat` is backdated 60 s for clock
 * drift, as GitHub advises; `exp` stays within GitHub's 10-minute limit.
 */
export async function signAppJwt(options: AppJwtOptions): Promise<Result<Secret, GitHubAppError>> {
  const key = await importRsaPrivateKey(options.privateKey);
  if (!key.ok) return key;
  const now = Math.floor((options.now ?? Date.now()) / 1000);
  const lifetime = Math.min(options.lifetimeSeconds ?? 540, 600);
  const header = base64urlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64urlText(
    JSON.stringify({ iat: now - 60, exp: now + lifetime, iss: String(options.issuer) }),
  );
  const input = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key.value,
    new TextEncoder().encode(input),
  );
  return ok(secret(`${input}.${base64url(new Uint8Array(signature))}`));
}

/**
 * Imports a PEM RSA private key for RS256 signing. GitHub issues PKCS#1
 * (`BEGIN RSA PRIVATE KEY`), which WebCrypto can't import, so it is wrapped
 * into PKCS#8 first. PKCS#8 (`BEGIN PRIVATE KEY`) is taken as is.
 */
export async function importRsaPrivateKey(pem: Secret): Promise<Result<CryptoKey, GitHubAppError>> {
  const bad = (why: string) => fail(appError("invalid_private_key", `the private key ${why}`));
  const text = pem.expose();
  const begin = /-----BEGIN (RSA )?PRIVATE KEY-----/.exec(text);
  if (!begin) return bad("is not a PEM RSA private key");
  const start = begin.index + begin[0].length;
  const end = /-----END (RSA )?PRIVATE KEY-----/g;
  end.lastIndex = start + 1; // Require a nonempty body.
  const close = end.exec(text);
  if (!close) return bad("is not a PEM RSA private key");
  if (begin[1] !== close[1]) return bad("has mismatched PEM labels");
  let der: Uint8Array;
  try {
    der = Uint8Array.from(atob(text.slice(start, close.index).replace(/\s+/g, "")), (c) =>
      c.charCodeAt(0),
    );
  } catch {
    return bad("is not valid base64");
  }
  const pkcs8 = begin[1] === undefined ? der : pkcs1ToPkcs8(der);
  try {
    const key = await crypto.subtle.importKey(
      "pkcs8",
      pkcs8,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return ok(key);
  } catch {
    // The runtime's message is dropped on purpose; it is not useful and is not ours to vet.
    return bad("could not be imported");
  }
}

// AlgorithmIdentifier { rsaEncryption (1.2.840.113549.1.1.1), NULL }
const RSA_ALGORITHM = Uint8Array.of(
  0x30,
  0x0d,
  0x06,
  0x09,
  0x2a,
  0x86,
  0x48,
  0x86,
  0xf7,
  0x0d,
  0x01,
  0x01,
  0x01,
  0x05,
  0x00,
);
const VERSION_0 = Uint8Array.of(0x02, 0x01, 0x00);

/** PrivateKeyInfo ::= SEQUENCE { version 0, algorithm, OCTET STRING pkcs1 } (RFC 5208). */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const octet = concat(Uint8Array.of(0x04), derLength(pkcs1.length), pkcs1);
  const content = concat(VERSION_0, RSA_ALGORITHM, octet);
  return concat(Uint8Array.of(0x30), derLength(content.length), content);
}

function derLength(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
