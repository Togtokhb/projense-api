import { test } from 'node:test'
import * as assert from 'node:assert'
import {
  UrlNotAllowedError,
  assertUrlAllowed,
  isPrivateAddress,
  parseAllowList,
  parseHttpUrl
} from '../../src/shared/url-guard'

test('only http and https addresses are accepted', async () => {
  assert.strictEqual(parseHttpUrl('http://example.com/api').hostname, 'example.com')
  assert.strictEqual(parseHttpUrl('https://example.com').protocol, 'https:')

  for (const value of ['file:///etc/passwd', 'ftp://example.com', 'not a url', '']) {
    assert.throws(() => parseHttpUrl(value), UrlNotAllowedError, value)
  }
})

test('a public address is allowed', async () => {
  const url = await assertUrlAllowed('http://202.170.69.20:8080/Task/api/v1')
  assert.strictEqual(url.hostname, '202.170.69.20')
})

test('the cloud metadata service is never reachable', async () => {
  // It hands out the credentials of the whole deployment, and no project tool
  // lives there — so it stays blocked even when an operator names it.
  for (const value of [
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/'
  ]) {
    await assert.rejects(
      () => assertUrlAllowed(value, { allowedHosts: ['169.254.169.254', 'metadata.google.internal'] }),
      (err: Error) => err instanceof UrlNotAllowedError && /not permitted/.test(err.message)
    )
  }
})

test('an internal address is refused by default', async () => {
  for (const value of [
    'http://127.0.0.1:27017/x',
    'http://10.0.3.14:8080/api',
    'http://192.168.1.5/api',
    'http://172.16.0.9/api'
  ]) {
    await assert.rejects(
      () => assertUrlAllowed(value),
      (err: Error) => err instanceof UrlNotAllowedError && /internal network/.test(err.message),
      value
    )
  }
})

test('an internal address an operator has named is allowed', async () => {
  // A customer's task system may well be on a private network; the point is
  // that the operator decides, not whoever fills in the form.
  const single = await assertUrlAllowed('http://10.0.3.14:8080/api', {
    allowedHosts: ['10.0.3.14']
  })
  assert.strictEqual(single.hostname, '10.0.3.14')

  const range = await assertUrlAllowed('http://10.0.3.14:8080/api', {
    allowedHosts: ['10.0.0.0/8']
  })
  assert.strictEqual(range.hostname, '10.0.3.14')
})

test('a range does not permit addresses outside it', async () => {
  await assert.rejects(
    () => assertUrlAllowed('http://192.168.1.5/api', { allowedHosts: ['10.0.0.0/8'] }),
    UrlNotAllowedError
  )
})

test('a name that resolves to an internal address is refused', async () => {
  // localhost resolves to 127.0.0.1, so the check has to look at the address
  // rather than at the text.
  await assert.rejects(
    () => assertUrlAllowed('http://localhost:3000/api'),
    (err: Error) => err instanceof UrlNotAllowedError && /internal network/.test(err.message)
  )

  const named = await assertUrlAllowed('http://localhost:3000/api', {
    allowedHosts: ['localhost']
  })
  assert.strictEqual(named.hostname, 'localhost')
})

test('a name that cannot be resolved is refused', async () => {
  await assert.rejects(
    () => assertUrlAllowed('http://this-host-does-not-exist.invalid/api'),
    (err: Error) => err instanceof UrlNotAllowedError && /could not be resolved/.test(err.message)
  )
})

test('private ranges are recognised', async () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '172.20.0.1', '192.168.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1']) {
    assert.strictEqual(isPrivateAddress(ip), true, ip)
  }

  for (const ip of ['8.8.8.8', '202.170.69.20', '172.32.0.1', '2606:4700::1111']) {
    assert.strictEqual(isPrivateAddress(ip), false, ip)
  }
})

test('the allow list setting is read as a comma-separated list', async () => {
  assert.deepStrictEqual(parseAllowList('jira.internal, 10.0.0.0/8 ,'), ['jira.internal', '10.0.0.0/8'])
  assert.deepStrictEqual(parseAllowList(''), [])
  assert.deepStrictEqual(parseAllowList(undefined), [])
})
