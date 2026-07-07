jest.mock('@actions/exec');
const exec = require('@actions/exec');
const { runWithRetries, buildShellInvocation, sleep } = require('../src/index');

describe('buildShellInvocation', () => {
  it('builds bash invocation by default', () => {
    expect(buildShellInvocation('bash', 'echo hi')).toEqual({
      exe: 'bash',
      args: ['-c', 'echo hi'],
    });
  });

  it('builds pwsh invocation', () => {
    expect(buildShellInvocation('pwsh', 'Write-Host hi')).toEqual({
      exe: 'pwsh',
      args: ['-Command', 'Write-Host hi'],
    });
  });

  it('builds cmd invocation', () => {
    expect(buildShellInvocation('cmd', 'echo hi')).toEqual({
      exe: 'cmd',
      args: ['/c', 'echo hi'],
    });
  });

  it('builds sh invocation', () => {
    expect(buildShellInvocation('sh', 'echo hi')).toEqual({
      exe: 'sh',
      args: ['-c', 'echo hi'],
    });
  });

  it('falls back to bash for unknown shells', () => {
    expect(buildShellInvocation('unknown', 'echo hi')).toEqual({
      exe: 'bash',
      args: ['-c', 'echo hi'],
    });
  });
});

describe('runWithRetries', () => {
  const noopSleep = () => Promise.resolve();

  beforeEach(() => {
    exec.exec.mockReset();
  });

  it('succeeds on first attempt without retrying', async () => {
    exec.exec.mockResolvedValue(0);

    const result = await runWithRetries({
      command: 'echo hi',
      maxAttempts: 3,
      sleepFn: noopSleep,
    });

    expect(result).toEqual({ attempts: 1, succeeded: true, lastExitCode: 0 });
    expect(exec.exec).toHaveBeenCalledTimes(1);
  });

  it('retries on failure and eventually succeeds', async () => {
    exec.exec
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);

    const result = await runWithRetries({
      command: 'flaky-command',
      maxAttempts: 3,
      sleepFn: noopSleep,
    });

    expect(result).toEqual({ attempts: 3, succeeded: true, lastExitCode: 0 });
    expect(exec.exec).toHaveBeenCalledTimes(3);
  });

  it('gives up after max attempts and reports failure', async () => {
    exec.exec.mockResolvedValue(1);

    const result = await runWithRetries({
      command: 'always-fails',
      maxAttempts: 4,
      sleepFn: noopSleep,
    });

    expect(result).toEqual({ attempts: 4, succeeded: false, lastExitCode: 1 });
    expect(exec.exec).toHaveBeenCalledTimes(4);
  });

  it('applies exponential backoff delays between attempts', async () => {
    exec.exec.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    const delays = [];
    const trackingSleep = (ms) => {
      delays.push(ms);
      return Promise.resolve();
    };

    await runWithRetries({
      command: 'flaky',
      maxAttempts: 3,
      backoffSeconds: 2,
      backoffMultiplier: 3,
      sleepFn: trackingSleep,
    });

    expect(delays).toEqual([2000, 6000]);
  });

  it('caps backoff delay at max-backoff-seconds', async () => {
    exec.exec.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    const delays = [];
    const trackingSleep = (ms) => {
      delays.push(ms);
      return Promise.resolve();
    };

    await runWithRetries({
      command: 'flaky',
      maxAttempts: 3,
      backoffSeconds: 10,
      backoffMultiplier: 10,
      maxBackoffSeconds: 15,
      sleepFn: trackingSleep,
    });

    expect(delays).toEqual([10000, 15000]);
  });

  it('throws if max-attempts is less than 1', async () => {
    await expect(runWithRetries({ command: 'x', maxAttempts: 0 })).rejects.toThrow(
      'max-attempts must be at least 1'
    );
  });

  it('treats a timed-out attempt as a failure (exit code 124) and retries', async () => {
    exec.exec
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(0), 50)))
      .mockResolvedValueOnce(0);

    const result = await runWithRetries({
      command: 'slow-then-ok',
      maxAttempts: 2,
      timeoutMs: 5,
      sleepFn: noopSleep,
    });

    expect(result.attempts).toBe(2);
    expect(result.succeeded).toBe(true);
  });
});

describe('sleep', () => {
  it('resolves after the given delay', async () => {
    const start = Date.now();
    await sleep(20);
    expect(Date.now() - start).toBeGreaterThanOrEqual(15);
  });
});
