/**
 * What a client is told when it connects — Claude, Cursor, anything but our
 * own agent, which has its own prompt.
 *
 * No tool is named: each is sent with its own description saying when to reach
 * for it, and the copy in prose is what falls out of step.
 */
export function serverInstructions (scope: 'organization' | 'project'): string {
  return [
    'Projense measures software projects from the systems their work is tracked in.',
    'Every tool is read-only, and each one says what it answers and when to call it.',
    '',
    'Every number you state must come from a tool result: never estimate or fill a gap.',
    'If the data is stale (see asOf and health.stale), say so.',
    'A measurement carries the `unit` it is read in, and the unit says how to write it:',
    '`ratio` is a percentage — "26%", never "0.26"; `hours` are whole hours — "27 hours",',
    'not "26.79"; `count` is a whole number — "15", not "14.67".',
    '`change` is the exception: it is a relative figure, never in the metric\'s unit.',
    'For a ratio, give both percentages rather than the change between them.',
    ...scope === 'organization'
      ? [
          '',
          'When filling a template, keep its design and fill only what the tools answer.',
          'Where no tool has the data, write that it is missing rather than leaving it blank or inventing it.'
        ]
      : []
  ].join('\n')
}
