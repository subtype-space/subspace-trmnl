import { expect, it } from 'vitest'
import { redactUrl } from '../../src/utils/logger.js'

it('masks the JWT and keeps the rest of the URL', () => {
  expect(redactUrl('/v1/trmnl/flights/manage?uuid=u-1&jwt=aaa.bbb.ccc&saved=1')).toBe(
    '/v1/trmnl/flights/manage?uuid=u-1&jwt=REDACTED&saved=1'
  )
  expect(redactUrl('/v1/trmnl/flights/markup')).toBe('/v1/trmnl/flights/markup')
})

it('masks the install code and the code inside the callback URL', () => {
  const callback = 'https://trmnl.com/plugin_settings/new?keyname=flights&code=inner-secret'
  expect(redactUrl(callback)).toBe('https://trmnl.com/plugin_settings/new?keyname=flights&code=REDACTED')
  // Raw, encoded and double-encoded
  for (const value of [callback, encodeURIComponent(callback), encodeURIComponent(encodeURIComponent(callback))]) {
    const out = redactUrl(`/v1/trmnl/flights/install?code=outer-secret&installation_callback_url=${value}`)
    expect(out).not.toContain('secret')
    expect(out).toContain('code=REDACTED&installation_callback_url=')
  }
})

it('masks deep nesting whole', () => {
  let url = 'https://a.example/?code=secret'
  for (let i = 0; i < 6; i++) url = `https://a.example/?next=${encodeURIComponent(url)}`
  expect(redactUrl(url)).not.toContain('secret')
})
