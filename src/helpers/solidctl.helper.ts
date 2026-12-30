/**
 * The exact solidctl package core runs through `npx` (build, seed, migrations, code generation).
 *
 * Pinned on purpose. `@latest` makes every server download and run whatever was last published
 * to npm, with this API's full environment (database password, secrets), so a broken or hijacked
 * release would reach every server on its own. A fixed version is always the one we tested.
 * Bump it when core needs a newer solidctl.
 */
export const SOLIDCTL_PACKAGE = '@solidxai/solidctl@0.1.52';
