/**
 * Resolves the secrets a run's scenarios reference, through the `aliases` allowlist the trusted caller
 * (TestHub) built for that run: each scenario key maps to the stored secret key to read. Returns a record
 * keyed by the ORIGINAL scenario keys, so the runner sees the names it asked for.
 *
 * Only keys present in `aliases` are resolved. A referenced key that is NOT in the allowlist is left
 * unresolved on purpose: the run then fails with a clear "missing secret" error at interpolation time,
 * rather than core reading an arbitrary global secret by that name. This stops a scenario from naming a
 * secret outside the application's own set (e.g. `${secret:OPENAI_API_KEY}`) to read it.
 */
export async function resolveWithAliases(
  keys: string[],
  aliases: Record<string, string> | undefined,
  resolveAvailable: (names: string[]) => Promise<Record<string, any>>,
): Promise<Record<string, any>> {
  const requested = Array.from(new Set((keys ?? []).filter(Boolean)));
  if (requested.length === 0 || !aliases) {
    return {};
  }

  const storedNameFor = (key: string): string | undefined => {
    const alias = aliases[key];
    return typeof alias === 'string' && alias ? alias : undefined;
  };

  // Only keys the caller explicitly allowlisted are read; everything else is dropped here.
  const allowed = requested.filter((key) => storedNameFor(key) !== undefined);
  if (allowed.length === 0) {
    return {};
  }

  const mappedNames = Array.from(new Set(allowed.map((key) => storedNameFor(key)!)));
  const resolvedByName = await resolveAvailable(mappedNames);

  const result: Record<string, any> = {};
  for (const key of allowed) {
    const name = storedNameFor(key)!;
    if (name in resolvedByName) {
      result[key] = resolvedByName[name];
    }
  }

  return result;
}
