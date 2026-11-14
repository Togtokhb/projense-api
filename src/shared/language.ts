/**
 * The languages this product writes in.
 *
 * A plain list, with no idea what is being written. It sits here rather than in
 * the AI module — where it began, as `Language` — because almost nothing
 * that reaches for it is writing a report or talking to a model: an invitation,
 * a password reset and an address confirmation all need a language, and none of
 * them is either.
 *
 * A project still stores its choice as `reportLanguage`, because that is what
 * the field means there: the language its reports go out in.
 */
export const LANGUAGES = ['mn', 'en'] as const
export type Language = typeof LANGUAGES[number]

/**
 * What a message goes out in when nobody has said which — an invitation to
 * somebody with no account yet, an address being confirmed.
 *
 * English, because a reader who cannot read it can still tell what it is and
 * who sent it, and the reverse is not true. A project says what its reports go
 * out in; this is only for the messages no project owns.
 */
export const DEFAULT_LANGUAGE: Language = 'en'

/**
 * Text written in every language at the moment it was created, rather than in
 * one and translated later. A record keeps what it said; the reader picks.
 */
export type Translated = Record<Language, string>

/**
 * One language's version of a stored sentence. A record written before text
 * carried both holds a plain string, and reads the same in either rather than
 * disappearing.
 */
export function inLanguage (value: Translated | string, language: Language): string {
  return typeof value === 'string' ? value : value[language]
}

/** The same sentence written once per language, which is what `Translated` is. */
export function everyLanguage (write: (language: Language) => string): Translated {
  return Object.fromEntries(LANGUAGES.map((language) => [language, write(language)])) as Translated
}
