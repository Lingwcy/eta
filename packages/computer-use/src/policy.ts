/**
 * Apps that reach past the workspace sandbox: shells, credential stores and system settings.
 * Outside full access, selecting one needs the user's approval. The native helper enforces
 * this on the resolved process, so names, substrings and pid selectors are covered too.
 */
export const restrictedApplications: readonly string[] = [
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "dev.warp.Warp-Stable",
  "com.mitchellh.ghostty",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "org.tabby",
  "com.apple.ScriptEditor2",
  "com.apple.Automator",
  "com.apple.shortcuts",
  "com.apple.Passwords",
  "com.apple.keychainaccess",
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.bitwarden.desktop",
  "org.keepassxc.keepassxc",
  "com.lastpass.LastPass",
  "com.dashlane.Dashlane",
  "me.proton.pass.electron",
  "com.apple.systempreferences",
];

/** The canonical identifier when `app` names a restricted application exactly. */
export function restrictedApplication(app: string): string | undefined {
  const name = app.trim().toLowerCase();
  return restrictedApplications.find((id) => id.toLowerCase() === name);
}
