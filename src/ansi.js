const ANSI_PATTERN = new RegExp(
  [
    '\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\|\\x9c)',
    '\\x1b[PX^_][^\\x1b]*(?:\\x1b\\\\|\\x07|\\x9c)',
    '[\\x1b\\x9b][[\\]()#;?]*(?:\\d{1,4}(?:[;:]\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]',
    '\\x1b[ -/]*[@-~]',
  ].join('|'),
  'g',
);

export function stripAnsi(input) {
  return String(input).replace(ANSI_PATTERN, '');
}
