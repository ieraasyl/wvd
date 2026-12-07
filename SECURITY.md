# Security policy

## Supported versions

Only the [latest release](https://github.com/ieraasyl/wvd/releases/latest)
gets security fixes. Fixes ship as a new release, so update with
`brew upgrade wvd` or by downloading the new archive.

## Report a vulnerability

Please report it privately through
[GitHub's vulnerability reporting](https://github.com/ieraasyl/wvd/security/advisories/new),
not in a public issue. Include the wvd version, your OS, and the steps or files
that trigger it.

You'll get a reply within a week. Once a fix is released, the advisory is
published with credit to you, unless you'd rather stay anonymous.

Examples of what to report:

- A file or folder name in a media library that makes wvd run a command, write
  outside its data directory, or pass unexpected options to mpv.
- A history file that does something other than merge watch history when
  imported with `wvd history import`.
- Another user on the same computer reading or controlling playback through
  wvd's files, such as the mpv IPC socket.
