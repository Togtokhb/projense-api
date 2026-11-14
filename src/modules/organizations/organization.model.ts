import { Connection, Schema, Types } from 'mongoose'

export interface Organization {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  createdAt: Date;
  updatedAt: Date;
}

const organizationSchema = new Schema<Organization>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /**
     * A URL-safe form of the name, kept for the day something needs one.
     *
     * Not unique. Nothing looks an organization up by it, so a duplicate costs
     * nothing — and enforcing it here once meant two organizations could share
     * a name as long as their slugs differed, which is the wrong way round.
     */
    slug: { type: String, required: true, lowercase: true, trim: true }
  },
  { timestamps: true, collection: 'organizations' }
)

/**
 * Two organizations may not share a name.
 *
 * The name is what people see — in the organization list, in an invitation, at
 * the top of a report. Two of them called the same thing is not a tidiness
 * problem but an ambiguity nobody can resolve from the screen.
 *
 * Compared without regard to case, so `Мобиком` and `мобиком` are one name.
 * They differ only in how somebody typed it.
 */
organizationSchema.index(
  { name: 1 },
  { unique: true, collation: { locale: 'mn', strength: 2 } }
)

export function organizationModel (connection: Connection) {
  return connection.model<Organization>('Organization', organizationSchema)
}
