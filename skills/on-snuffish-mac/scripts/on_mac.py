#!/usr/bin/env python3
"""Run one task on Christoffers-MacBook-Pro in a detached tmux session and fetch the results.

The same subcommands as /on-snuffish-pc's on_pc.py (start, status, wait, fetch, list, tail,
push-artifacts), pointed at the Mac. The host comes from ON_MAC_HOST (default
christoffers-macbook-pro, the Tailscale name). Every remote command first puts Homebrew's
/opt/homebrew/bin on PATH (a non-login ssh shell on the Mac lacks tmux and claude) and sets
COPYFILE_DISABLE=1 (else the Mac's bsdtar sends AppleDouble ._* files back with each fetch).
Exit 2 = setup error (host unreachable, bad arguments, unknown run id).
"""

from __future__ import annotations

import sys
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_DIR.parent / "on-snuffish-pc" / "scripts"))
import on_pc  # noqa: E402

MAC = on_pc.Target(skill="on-snuffish-mac", host_env="ON_MAC_HOST",
                   default_host="christoffers-macbook-pro", word="Mac", tag="onmac",
                   git_name="on-mac", rules=SKILL_DIR / "references" / "mac-rules.md",
                   script=Path(__file__).resolve(), doc=__doc__,
                   remote_prelude="export PATH=/opt/homebrew/bin:$PATH COPYFILE_DISABLE=1")


def main(argv: list[str] | None = None) -> int:
    on_pc.configure(MAC)
    return on_pc.main(argv)


if __name__ == "__main__":
    sys.exit(main())
