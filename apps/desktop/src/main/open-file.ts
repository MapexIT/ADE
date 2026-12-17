import { basename, extname } from 'node:path';

const TEXT = new Set(
  'txt md mdx markdown rst adoc log csv tsv json jsonc json5 yaml yml toml ini cfg conf env editorconfig gitignore gitattributes xml svg css scss sass less ts tsx mts cts jsx vue svelte astro c h cc cpp hpp cs fs go rs java kt kts scala swift dart sql graphql gql proto tf tfvars hcl lock patch diff ipynb pdf png jpg jpeg gif webp bmp ico'.split(
    ' ',
  ),
);

/**
 * ED-02: whether a file may be handed to the program the system has for its kind. For a script or a program that is not
 * an editor but the thing that runs it, and an agent may have written the file; so only kinds known to be read are. Pure.
 */
export function safeToOpen(path: string): boolean {
  const name = basename(path).replace(/[. ]+$/, ''); // Windows ignores dots and spaces at the end
  const ext = (extname(name) || (name.startsWith('.') ? name : '')).slice(1).toLowerCase();
  return TEXT.has(ext);
}
