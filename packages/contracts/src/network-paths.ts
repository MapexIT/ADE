/**
 * Hunt 7: Windows paths that reach another machine or the device namespace: UNC (`\\server\share\...`, also with
 * forward slashes) and device paths (`\\?\...`, `\\.\...`). Merely asking whether such a path exists makes Windows
 * contact the server and offer the user's credentials (an NTLM hash) to it, so ADE checks the text before any file
 * system call. Pure (`platform` is `process.platform`; contracts also load in the renderer, which has no `process`).
 */
export function isDevicePath(path: string, platform: string): boolean {
  return platform === 'win32' && /^[\\/]{2}[?.][\\/]/.test(path);
}

export function isNetworkPath(path: string, platform: string): boolean {
  return platform === 'win32' && /^[\\/]{2}/.test(path);
}
