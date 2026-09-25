/**
 * Every child process the wizard starts goes through here, so the Windows
 * rule is applied once. npm installs `firebase` and `pnpm` as `.cmd` shims,
 * and Windows starts a `.cmd` only through a shell: without one, execFile
 * fails with ENOENT and an installed CLI looks "not installed". So on win32
 * a bare command name runs through the shell, its arguments quoted where
 * they carry spaces or shell characters; an absolute path (process.execPath)
 * and every other platform run the file directly, arguments untouched.
 */
import { execFileSync, spawn } from "node:child_process";
import { posix, win32 } from "node:path";
import process from "node:process";

/**
 * One argument as cmd.exe reads it: wrapped in double quotes when it holds
 * whitespace, a quote, or a character the shell would act on.
 * @param {string} arg
 */
export function quoteArg(arg) {
  return arg === "" || /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/**
 * How `cmd args…` starts on `platform`: the file, its argument list, and
 * whether a shell runs it. With a shell the whole line is the file and the
 * list is empty, so Node never concatenates unquoted arguments itself.
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} [platform]
 * @returns {{ file: string, args: string[], shell: boolean }}
 */
export function commandLine(cmd, args, platform = process.platform) {
  const windows = platform === "win32";
  if (!windows || (windows ? win32 : posix).isAbsolute(cmd)) return { file: cmd, args, shell: false };
  return { file: [cmd, ...args].map(quoteArg).join(" "), args: [], shell: true };
}

/**
 * execFileSync with the Windows rule: returns stdout, throws on a non-zero
 * exit (the error carries `status`, `stdout`, `stderr`).
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {import("node:child_process").ExecFileSyncOptions} [opts]
 * @returns {any} stdout (a string with an `encoding`)
 */
export function run(cmd, args = [], opts = {}) {
  const line = commandLine(cmd, args);
  return execFileSync(line.file, line.args, { ...opts, shell: line.shell });
}

/**
 * A command whose output matters only when it fails: stdout and stderr are
 * kept (and `output`, both in the order they arrived), resolved on exit 0.
 * Any other exit rejects with the same fields and `status` on the error,
 * so the caller can print what the command said. `inherit` hands the
 * terminal to the command instead (--verbose); `input` goes to its stdin,
 * which is closed otherwise.
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, input?: string, inherit?: boolean }} [opts]
 * @returns {Promise<{ stdout: string, stderr: string, output: string }>}
 */
export function runCaptured(cmd, args = [], { cwd, env, input, inherit = false } = {}) {
  const line = commandLine(cmd, args);
  return new Promise((resolve, reject) => {
    const out = inherit ? "inherit" : "pipe";
    const child = spawn(line.file, line.args, {
      cwd,
      env,
      shell: line.shell,
      stdio: [input === undefined ? "ignore" : "pipe", out, out],
    });
    const seen = { stdout: "", stderr: "", output: "" };
    for (const name of /** @type {const} */ (["stdout", "stderr"])) {
      child[name]?.setEncoding("utf8");
      child[name]?.on("data", (chunk) => {
        seen[name] += chunk;
        seen.output += chunk;
      });
    }
    if (input !== undefined) child.stdin?.end(input);
    child.on("error", (error) => reject(Object.assign(error, seen)));
    child.on("close", (status) => {
      if (status === 0) resolve(seen);
      else reject(Object.assign(new Error(`${cmd} ${args.join(" ")} exited with ${status}`), { status, ...seen }));
    });
  });
}
