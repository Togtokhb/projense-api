/**
 * Turning what a provider refused into a sentence somebody can act on.
 *
 * What arrives is not a message but an envelope: an HTTP status, a JSON body,
 * a request id, and — because the calls go through LangChain — a documentation
 * link on the end. Passing all of that to an administrator who mistyped a key
 * buries the one useful phrase in it.
 *
 * The provider's own words are kept rather than replaced. They say something
 * specific — that a key is wrong, that a model does not exist, that an account
 * has no credit — and a sentence of ours would throw that away.
 *
 * This knows the shape of what Anthropic, OpenAI and LangChain produce, which
 * is why it lives beside the adapters and not in `shared`.
 */

/**
 * Long enough for a real explanation, short enough to store and to read.
 *
 * The result is written to `lastError` on the connection and shown in a form,
 * so a provider having a bad day must not be able to put ten kilobytes in
 * either.
 */
const MAX_LENGTH = 300

/** The first `{...}` in a string, if it parses. */
function embeddedJson (text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined

  try {
    const parsed = JSON.parse(text.slice(start, end + 1))
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined
  } catch {
    return undefined
  }
}

export function providerMessage (err: unknown): string {
  const raw = (err as Error | undefined)?.message

  if (typeof raw !== 'string' || raw.trim() === '') {
    return 'The provider did not say why it refused'
  }

  // Everything up to the first blank line. LangChain appends a documentation
  // link after one, and that link is about LangChain rather than about what
  // went wrong here.
  let text = raw.split(/\n\s*\n/)[0].trim()

  const body = embeddedJson(text)
  if (body) {
    const nested = (body.error as { message?: unknown } | undefined)?.message ?? body.message
    if (typeof nested === 'string' && nested.trim() !== '') text = nested.trim()
  }

  // A bare status on the front says nothing the sentence after it does not.
  text = text.replace(/^\d{3}\s+/, '').trim()

  if (text === '') return 'The provider did not say why it refused'

  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text
}
