/**
 * Windows only. ADE runs its bundled agent adapters with Electron's own binary, a GUI program without a console. A
 * console program such a process starts gets a new console window of its own unless it is started hidden, and Codex's
 * adapter does not ask for that. Loaded in front of an adapter (`--require`), this hides every program the adapter
 * starts, and loads itself in front of the scripts it runs with the same binary, which start programs in their turn.
 * The adapter's and the agent's own files stay as they are.
 */
'use strict';
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

/** `args` starts with the program's own name; nothing is added twice (`fork` already hands on its parent's options). */
const withHook = (args) => (args.length < 2 || args.includes(__filename) ? args : [args[0], '--require', __filename, ...args.slice(1)]);

// spawn, execFile, exec and fork all end here, with their options already put in order.
const start = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  const args = options.file === process.execPath && Array.isArray(options.args) ? withHook(options.args) : options.args;
  return start.call(this, { ...options, args, windowsHide: true });
};

// The ones that wait do not.
for (const name of ['spawnSync', 'execFileSync']) {
  const run = childProcess[name];
  childProcess[name] = (file, args, options) => (Array.isArray(args) ? run(file, args, { ...options, windowsHide: true }) : run(file, { ...(args ?? options), windowsHide: true }));
}
const execSync = childProcess.execSync;
childProcess.execSync = (command, options) => execSync(command, { ...options, windowsHide: true });
syncBuiltinESMExports();
