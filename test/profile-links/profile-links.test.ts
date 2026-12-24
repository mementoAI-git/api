import {describe, expect, it} from 'vitest';
import {
  normalizeProfileLinkUrl,
  parseProfileLinks,
} from '../../src/utils/profile-links';

describe('profile links', () => {
  it('keeps https addresses and tidies labels', () => {
    expect(
      parseProfileLinks([
        {label: '  My   site ', url: 'https://groot.dev'},
        {label: 'Newsletter', url: 'https://groot.substack.com/'},
      ]),
    ).toEqual([
      {label: 'My site', url: 'https://groot.dev/'},
      {label: 'Newsletter', url: 'https://groot.substack.com/'},
    ]);
    expect(parseProfileLinks([])).toEqual([]);
  });

  it('refuses unsafe or malformed addresses', () => {
    for (const url of [
      'http://groot.dev',
      'javascript:alert(1)',
      'https://user:pass@groot.dev',
      'https://groot.dev:8080',
      'https://localhost',
      'groot.dev',
      `https://groot.dev/${'a'.repeat(600)}`,
    ])
      expect(normalizeProfileLinkUrl(url)).toBeNull();
  });

  it('refuses the whole list when one entry is bad', () => {
    expect(parseProfileLinks({label: 'a', url: 'https://a.co'})).toBeNull();
    expect(parseProfileLinks([{label: '', url: 'https://a.co'}])).toBeNull();
    expect(
      parseProfileLinks([{label: 'x'.repeat(41), url: 'https://a.co'}]),
    ).toBeNull();
    expect(
      parseProfileLinks(
        Array.from({length: 11}, () => ({label: 'a', url: 'https://a.co'})),
      ),
    ).toBeNull();
  });
});
