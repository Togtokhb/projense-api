import { registerModels } from '../../../src/providers/allcall-pms/models'

/**
 * AllCall's models, for tests that seed or read its records directly. The
 * application keeps them inside the provider; a test reaches them the way the
 * provider does, through the same connection.
 */
export function allcall (app: any) {
  return registerModels(app.mongo)
}
