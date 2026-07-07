const core = require('@actions/core');
const exec = require('@actions/exec');

/**
 * Sleep for the given number of milliseconds.
 * @param {number} ms
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build the executable + args needed to invoke `command` under the given shell.
 * @param {string} shell
 * @param {string} command
 */
function buildShellInvocation(shell, command) {
  switch (shell) {
    case 'pwsh':
      return { exe: 'pwsh', args: ['-Command', command] };
    case 'cmd':
      return { exe: 'cmd', args: ['/c', command] };
    case 'sh':
      return { exe: 'sh', args: ['-c', command] };
    case 'bash':
    default:
      return { exe: 'bash', args: ['-c', command] };
  }
}

/**
 * Run a command once with an optional timeout. Resolves with the exit code,
 * or rejects with an Error tagged `.timedOut = true` if the timeout elapses first.
 * @param {string} command
 * @param {string} shell
 * @param {string} cwd
 * @param {number} timeoutMs 0 means no timeout.
 */
async function runOnce(command, shell, cwd, timeoutMs) {
  const { exe, args } = buildShellInvocation(shell, command);

  const execPromise = exec.exec(exe, args, {
    cwd,
    ignoreReturnCode: true,
  });

  if (!timeoutMs || timeoutMs <= 0) {
    return execPromise;
  }

  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Command timed out after ${timeoutMs}ms`);
      err.timedOut = true;
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([execPromise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `command` with exponential-backoff retries.
 * @param {object} options
 * @param {(msg: string) => void} [options.info]
 * @param {(msg: string) => void} [options.warn]
 * @returns {Promise<{attempts: number, succeeded: boolean, lastExitCode: number}>}
 */
async function runWithRetries({
  command,
  maxAttempts = 3,
  backoffSeconds = 2,
  backoffMultiplier = 2,
  maxBackoffSeconds = 60,
  timeoutMs = 0,
  shell = 'bash',
  cwd = '.',
  info = () => {},
  warn = () => {},
  sleepFn = sleep,
}) {
  if (maxAttempts < 1) {
    throw new Error('max-attempts must be at least 1');
  }

  let delaySeconds = backoffSeconds;
  let attempt = 0;
  let lastExitCode = 1;

  while (attempt < maxAttempts) {
    attempt += 1;
    info(`▶ Attempt ${attempt}/${maxAttempts}: ${command}`);

    try {
      lastExitCode = await runOnce(command, shell, cwd, timeoutMs);
    } catch (err) {
      if (err.timedOut) {
        warn(`Attempt ${attempt} timed out.`);
        lastExitCode = 124;
      } else {
        throw err;
      }
    }

    if (lastExitCode === 0) {
      info(`✔ Succeeded on attempt ${attempt}.`);
      return { attempts: attempt, succeeded: true, lastExitCode };
    }

    if (attempt < maxAttempts) {
      warn(
        `✘ Attempt ${attempt} failed with exit code ${lastExitCode}. Retrying in ${delaySeconds}s...`
      );
      await sleepFn(delaySeconds * 1000);
      delaySeconds = Math.min(delaySeconds * backoffMultiplier, maxBackoffSeconds);
    }
  }

  return { attempts: attempt, succeeded: false, lastExitCode };
}

async function run() {
  try {
    const command = core.getInput('command', { required: true });
    const maxAttempts = parseInt(core.getInput('max-attempts') || '3', 10);
    const backoffSeconds = parseFloat(core.getInput('backoff-seconds') || '2');
    const backoffMultiplier = parseFloat(core.getInput('backoff-multiplier') || '2');
    const maxBackoffSeconds = parseFloat(core.getInput('max-backoff-seconds') || '60');
    const timeoutMinutes = parseFloat(core.getInput('timeout-minutes') || '0');
    const shell = core.getInput('shell') || 'bash';
    const cwd = core.getInput('working-directory') || '.';
    const timeoutMs = timeoutMinutes > 0 ? timeoutMinutes * 60 * 1000 : 0;

    const result = await runWithRetries({
      command,
      maxAttempts,
      backoffSeconds,
      backoffMultiplier,
      maxBackoffSeconds,
      timeoutMs,
      shell,
      cwd,
      info: core.info,
      warn: core.warning,
    });

    core.setOutput('attempts', String(result.attempts));
    core.setOutput('succeeded', String(result.succeeded));

    if (!result.succeeded) {
      core.setFailed(
        `Command failed after ${result.attempts} attempts (last exit code ${result.lastExitCode}).`
      );
    }
  } catch (error) {
    core.setFailed(error.message);
  }
}

module.exports = { run, sleep, runOnce, runWithRetries, buildShellInvocation };

if (require.main === module) {
  run();
}
