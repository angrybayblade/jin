/** Parse .gitmodules into submodule name -> keys (path, url, branch). Used by every workspace made of submodules. */
export function parseGitmodules(text: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  let current: Record<string, string> | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const head = line.match(/^\[submodule "(.+)"\]$/);
    if (head) out.set(head[1]!, (current = {}));
    else if (current && line.includes("=")) {
      const [k, ...v] = line.split("=");
      current[k!.trim()] = v.join("=").trim();
    }
  }
  return out;
}

/** The GitHub owner of a remote URL (git@github.com:owner/x.git, https://github.com/owner/x). */
export const githubOwnerOf = (url: string | undefined) => url?.match(/github\.com[:/]([\w.-]+)\//)?.[1];
