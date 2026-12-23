/**
 * Links a person adds to their profile beyond the known social platforms: a website, a portfolio,
 * a newsletter. Each has a short label and an https address.
 */
export interface ProfileLink {
  label: string;
  url: string;
}

export const MAX_PROFILE_LINKS = 10;
const MAX_LABEL = 40;
const MAX_URL = 500;

/** An https address with no credentials or port, or null. */
export function normalizeProfileLinkUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL) return null;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.includes('.')
    )
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** The whole list, replacing what was saved; null when any entry is invalid. */
export function parseProfileLinks(value: unknown): ProfileLink[] | null {
  if (!Array.isArray(value) || value.length > MAX_PROFILE_LINKS) return null;
  const links: ProfileLink[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    const {label, url} = entry as {label?: unknown; url?: unknown};
    if (typeof label !== 'string') return null;
    const name = label.trim().replace(/\s+/g, ' ');
    if (!name || name.length > MAX_LABEL) return null;
    const href = normalizeProfileLinkUrl(url);
    if (!href) return null;
    links.push({label: name, url: href});
  }
  return links;
}
