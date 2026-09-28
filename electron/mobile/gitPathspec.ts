/**
 * `--` ends option parsing, but Git still interprets following values as
 * pathspec patterns. Mobile paths are server-resolved identifiers, so retain
 * their exact spelling when handing them to a Git pathspec consumer.
 */
export function mobileGitLiteralPathspec(displayPath: string): string {
  return `:(literal)${displayPath}`
}
