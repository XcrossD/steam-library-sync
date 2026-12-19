import { describe, expect, it } from 'vitest';
import { parseSteamCookies } from '../src/core/providers/steam.js';

describe('parseSteamCookies', () => {
  it('selects only store.steampowered.com steamLoginSecure and sessionid from multi-domain cookies', () => {
    const cookies = [
      'steamRefresh_steam=refresh_token; Domain=login.steampowered.com; Path=/; HttpOnly',
      'ak_bmsc=akamai_val; Domain=.steampowered.com; Path=/',
      'steamLoginSecure=checkout_token; Path=/; Secure; HttpOnly; Domain=checkout.steampowered.com',
      'steamCountry=US|abc; Path=/; Domain=help.steampowered.com',
      'steamLoginSecure=help_token; Path=/; Secure; HttpOnly; Domain=help.steampowered.com',
      'steamCountry=US|def; Path=/; Domain=steamcommunity.com',
      'steamLoginSecure=community_token; Path=/; Secure; HttpOnly; Domain=steamcommunity.com',
      'steamCountry=US|ghi; Path=/; Domain=steam.tv',
      'steamLoginSecure=tv_token; Path=/; Secure; HttpOnly; Domain=steam.tv',
      'steamLoginSecure=STORE_TOKEN_WIN; Path=/; Secure; HttpOnly; Domain=store.steampowered.com',
      'sessionid=ROOT_SESS; Path=/; Secure; Domain=.steampowered.com',
      'sessionid=checkout_sess; Path=/; Secure; Domain=checkout.steampowered.com',
      'sessionid=help_sess; Path=/; Secure; Domain=help.steampowered.com',
      'sessionid=community_sess; Path=/; Secure; Domain=steamcommunity.com',
      'sessionid=tv_sess; Path=/; Secure; Domain=steam.tv',
      'sessionid=STORE_SESS_WIN; Path=/; Secure; Domain=store.steampowered.com',
    ];

    const parsed = parseSteamCookies(cookies);
    expect(parsed.steamLoginSecure).toBe('STORE_TOKEN_WIN');
    expect(parsed.sessionId).toBe('STORE_SESS_WIN');
    expect(parsed.cookieHeader).toBe('sessionid=STORE_SESS_WIN; steamLoginSecure=STORE_TOKEN_WIN');
  });

  it('falls back to .steampowered.com and generates sessionid if missing', () => {
    const cookies = [
      'steamLoginSecure=ROOT_TOKEN; Path=/; Domain=.steampowered.com',
      'steamLoginSecure=community_token; Path=/; Domain=steamcommunity.com',
    ];
    const parsed = parseSteamCookies(cookies);
    expect(parsed.steamLoginSecure).toBe('ROOT_TOKEN');
    expect(parsed.sessionId).toMatch(/^[0-9a-f]{24}$/);
  });

  it('throws when no store-compatible steamLoginSecure cookie is present', () => {
    const cookies = [
      'steamLoginSecure=community_token; Path=/; Domain=steamcommunity.com',
      'sessionid=community_sess; Path=/; Domain=steamcommunity.com',
    ];
    expect(() => parseSteamCookies(cookies)).toThrow(/store\.steampowered\.com/);
  });
});
