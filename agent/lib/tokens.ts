const STOP = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "our", "how", "what", "when",
  "does", "with", "from", "this", "that", "have", "has", "was", "into", "your", "about", "a",
  "an", "to", "of", "in", "on", "is", "or",
]);

export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const token of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (token.length > 1 && !STOP.has(token)) tokens.add(token);
  }
  return tokens;
}

export function intersectionSize(left: Set<string>, right: Set<string>): number {
  let count = 0;
  for (const token of left) if (right.has(token)) count += 1;
  return count;
}

/** Share of `denominator` tokens that also appear in `numerator`. */
export function overlap(numerator: Set<string>, denominator: Set<string>): number {
  if (denominator.size === 0) return 0;
  return Math.round((intersectionSize(numerator, denominator) / denominator.size) * 1e4) / 1e4;
}
