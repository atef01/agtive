import { execFileSync } from 'node:child_process';

export function clipboardCommands(env = process.env) {
  const platform = process.platform;

  if (platform === 'linux') {
    if (env.WAYLAND_DISPLAY) {
      return [['wl-copy']];
    }
    return [
      ['xclip', '-selection', 'clipboard'],
      ['xsel', '--clipboard', '--input'],
    ];
  }

  if (platform === 'darwin') {
    return [['pbcopy']];
  }

  if (platform === 'win32') {
    return [['clip']];
  }

  return [];
}

export async function copyToClipboard(text, { env = process.env } = {}) {
  const commands = clipboardCommands(env);
  if (!commands.length) {
    throw new Error(
      'agtive: no supported clipboard utility found for this platform. Install wl-copy, xclip, xsel, pbcopy, or clip.',
    );
  }

  const attempted = [];
  let lastError = null;

  for (const command of commands) {
    attempted.push(command[0]);
    try {
      execFileSync(command[0], command.slice(1), {
        input: String(text),
        encoding: 'utf8',
        stdio: ['pipe', 'ignore', 'pipe'],
        env,
      });
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(
    `agtive: failed to write to the clipboard (tried: ${attempted.join(
      ', ',
    )}). ${lastError && lastError.message ? lastError.message : ''}`.trim(),
  );
}
