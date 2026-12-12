// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the `?raw` import needs this declaration in every program that bundles this file
/// <reference path="./raw.d.ts" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import source from '../helper/ade-remote-helper.cjs?raw';

/**
 * HI-17: the helper's source, uploaded to the remote machine when its copy is missing or different. Bundlers (Vite,
 * electron-vite) inline it as text; plain Node (the code runner's MCP server runs the sources directly) imports the
 * module instead, so the file is read next to this one.
 */
export const HELPER_SOURCE: string =
  typeof source === 'string' ? source : readFileSync(fileURLToPath(new URL('../helper/ade-remote-helper.cjs', import.meta.url)), 'utf8');

/** The helper's version: the start of its SHA-256, so a changed helper lands in a folder of its own. */
export const HELPER_VERSION: string = createHash('sha256').update(HELPER_SOURCE).digest('hex').slice(0, 16);

/**
 * Runs in `~/.ade-remote/<version>/` with the remote `node` (`node -e`): says which Node it is and whether the
 * helper is already there (checked by hash), takes the upload when it is not, then hands the stream to the helper.
 * Written for any Node version, so even a too-old one can report itself.
 */
export const HELPER_LOADER = [
  "var fs=require('fs'),path=require('path'),crypto=require('crypto');",
  "var f=path.join(process.cwd(),'helper.cjs'),want=process.argv[1],have=false;",
  "try{have=crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0,16)===want}catch(e){}",
  "process.stdout.write(JSON.stringify({t:'loader',have:have,node:process.version})+'\\n');",
  'function go(rest){process.stdin.pause();require(f).start(rest)}',
  'if(have){go(Buffer.alloc(0))}else{var b=Buffer.alloc(0);var on=function(c){b=Buffer.concat([b,c]);var i=b.indexOf(10);if(i<0)return;',
  "process.stdin.removeListener('data',on);var m=JSON.parse(b.slice(0,i).toString('utf8'));var tmp=f+'.'+process.pid;",
  "fs.writeFileSync(tmp,m.source);fs.renameSync(tmp,f);go(b.slice(i+1))};process.stdin.on('data',on)}",
].join('');

/** Node's major version from `v20.11.1`, or null. Pure. */
export function nodeMajor(version: string): number | null {
  const m = /^v?(\d+)\./.exec(version.trim());
  return m ? Number(m[1]) : null;
}

export const MIN_NODE_MAJOR = 18;
