/**
 * A link from outside the factory (a forge's `html_url`, an agent's artifact manifest) as an
 * `href` a person may open: `https:` or `http:` only, with no credentials in it. Anything else
 * (`javascript:`, `data:`, a relative path, a URL with no `//` authority, a typo) is undefined, so the caller renders plain
 * text: a script URL must never run in the factory's origin, where the reviewer's session can
 * approve and act.
 */
export function safeHref(url: string | undefined): string | undefined {
  // Require an explicit authority: `new URL` would otherwise turn `https:foo/bar` or
  // `https:/foo/bar` into `https://foo/bar`, a host the producer never named.
  if (!url || !/^https?:\/\//i.test(url.trim())) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  if (u.username || u.password) return undefined;
  return u.href;
}
