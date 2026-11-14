/**
 * Turning a display name into something safe to put in a URL.
 *
 * Pure string work with no knowledge of what is being named. It lives here
 * rather than beside the organization model because it crosses a module
 * boundary already, and because a schema file is a poor place to keep a
 * transliteration table.
 */
/**
 * Mongolian Cyrillic in latin letters.
 *
 * Roughly MNS 5217, with the diacritics dropped: `ө` and `ү` become `o` and
 * `u` rather than `ö` and `ü`, because a slug is meant to survive being typed,
 * pasted and logged. The Russian letters are here too — `ё`, `щ`, `ъ`, `ы`,
 * `ь` — so a Russian name transliterates rather than disappearing.
 *
 * This is transliteration, not spelling. `Мобиком` becomes `mobikom`, not the
 * company's own `mobicom`: a brand's chosen latin form is knowledge no rule
 * has. That is acceptable where the slug identifies nothing — an organization
 * is identified by its name, which carries the unique index.
 */
const CYRILLIC: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  ө: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ү: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya'
}

/**
 * Turns a display name into a URL-safe form.
 *
 * Not unique, and not an identifier. It exists so that anything which one day
 * wants a readable path has one to use, and so that two Cyrillic names do not
 * both come out as the same placeholder.
 *
 * Returns an empty string when there was nothing to work with — a name written
 * in a script this does not know. The caller supplies its own fallback, rather
 * than being handed a placeholder it cannot tell apart from a real answer.
 *
 * Cyrillic is transliterated before anything is stripped. Order matters:
 * `NFKD` decomposes `й` into `и` and a breve, so a table applied afterwards
 * would see the wrong letter.
 */
export function slugify (name: string): string {
  const latin = name
    .toLowerCase()
    .replace(/[\u0400-\u04FF]/g, (letter) => CYRILLIC[letter] ?? '')

  return latin
    // `é` becomes `e` plus a combining acute, and the mark is then dropped
    // rather than left to become a dash — `renée` is `renee`, not `rene-e`.
    .normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    // Trimmed again: a cut at 48 can leave a dash on the end.
    .replace(/-+$/g, '')
}
