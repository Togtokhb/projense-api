/**
 * Stamps records the source stopped returning, and reports how many were newly
 * marked — not how many are missing in total, which would keep an alert firing
 * long after anything actually disappeared.
 */
export async function markMissing (
  model: { updateMany: (filter: object, update: object) => Promise<{ modifiedCount?: number }> },
  scope: object,
  presentIds: string[],
  now: Date
): Promise<number> {
  const result = await model.updateMany(
    // Stated as "everything the source did not send", so the database does the
    // subtraction. Loading the stored ids to work it out here is what made a
    // sync grow with the whole history of the connection.
    {
      ...scope,
      'source.externalId': { $nin: presentIds },
      missingSince: { $exists: false }
    },
    { $set: { missingSince: now } }
  )

  return result.modifiedCount ?? 0
}
