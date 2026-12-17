const TITLES = new Set(['dr', 'md', 'od', 'do', 'dds', 'dmd', 'phd', 'faao', 'np', 'pa']);

/** The words of a name, lower case, without titles and credentials: "Bhuta, Priya" and "Dr. Priya Bhuta" give the same set. */
function nameWords(name: string): Set<string> {
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '' && !TITLES.has(w));
  return new Set(words);
}

export type ProviderMatch = { ok: true; text: string } | { ok: false; problem: string };

/**
 * Finds the one Provider option that is the same person as `wanted`. Never picks by elimination: no match, or two
 * options naming the same words, is refused so a person chooses.
 */
export function matchProvider(optionTexts: string[], wanted: string): ProviderMatch {
  const want = nameWords(wanted);
  if (want.size === 0) return { ok: false, problem: 'The server sent no provider name, so Provider was not filled.' };
  const hits = optionTexts.filter((t) => {
    const words = nameWords(t);
    return words.size === want.size && [...want].every((w) => words.has(w));
  });
  if (hits.length === 1) return { ok: true, text: hits[0]!.trim() };
  return {
    ok: false,
    problem: hits.length === 0
      ? `No Provider option matches "${wanted}", so Provider was not filled. Choose it yourself.`
      : `"${wanted}" matches ${hits.length} Provider options, so none was chosen. Choose it yourself.`,
  };
}
