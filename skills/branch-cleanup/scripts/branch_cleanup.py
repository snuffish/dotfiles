#!/usr/bin/env python3
"""Sort a repo's local and origin branches into cleanup groups, then delete the groups the user approved.

  plan  <repo> --out <plan.json> [--org URL] [--project NAME] [--me NAME_OR_EMAIL]...
  apply <plan.json> --groups landed,abandoned,covered[,unique] --sides local[,remote] [--skip BRANCH]... [--apply]

Groups: keep (never deleted), landed, abandoned, covered, unique. See ../SKILL.md › Groups.
`apply` without --apply is a dry run. With --apply it writes a name→SHA backup first, deletes local
branches with `git branch -D` and origin branches with one leased push per batch (no --atomic: Azure
DevOps rejects it), then fetches and checks that every deleted ref is gone.
"""
import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import urllib.parse

STATUS_ORDER = ["keep", "landed", "abandoned", "covered", "unique"]
PROTECTED_PREFIXES = ("release/", "hotfix/")
RECENT_DAYS = 7
PUSH_BATCH = 40


def run(cmd, check=True):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if check and r.returncode:
        sys.exit(f"command failed ({r.returncode}): {' '.join(cmd)}\n{r.stderr.strip()}")
    return r


def git(repo, *args, check=True):
    return run(["git", "-C", repo, *args], check=check)


def ok(repo, *args):
    return git(repo, *args, check=False).returncode == 0


# --- host ---------------------------------------------------------------------------------------

def detect_host(url, org_override, project_override):
    u = url.strip()
    m = re.search(r"(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)[:/]v3/([^/]+)/([^/]+)/([^/]+?)(?:\.git)?$", u)
    if m:
        org, project, repo = (urllib.parse.unquote(x) for x in m.groups())
        org_url = f"https://{org}.visualstudio.com" if "visualstudio.com" in u else f"https://dev.azure.com/{org}"
        return {"kind": "ado", "org": org_override or org_url, "project": project_override or project, "repo": repo}
    m = re.search(r"dev\.azure\.com/([^/]+)/([^/]+)/_git/([^/?#]+)", u)
    if m:
        org, project, repo = (urllib.parse.unquote(x) for x in m.groups())
        return {"kind": "ado", "org": org_override or f"https://dev.azure.com/{org}", "project": project_override or project, "repo": repo}
    m = re.search(r"//(?:[^@/]+@)?([^./]+)\.visualstudio\.com/(?:DefaultCollection/)?([^/]+)/_git/([^/?#]+)", u)
    if m:
        org, project, repo = (urllib.parse.unquote(x) for x in m.groups())
        return {"kind": "ado", "org": org_override or f"https://{org}.visualstudio.com", "project": project_override or project, "repo": repo}
    m = re.search(r"github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?$", u)
    if m:
        return {"kind": "github", "owner": m.group(1), "repo": m.group(2)}
    return {"kind": "none"}


def fetch_prs(host):
    """Return PR dicts: id, src, tgt, status (active|completed|abandoned), draft, head, by (set of identities)."""
    if host["kind"] == "ado":
        q = "[].{id:pullRequestId,src:sourceRefName,tgt:targetRefName,status:status,draft:isDraft,head:lastMergeSourceCommit.commitId,name:createdBy.displayName,login:createdBy.uniqueName}"
        r = run(["az", "repos", "pr", "list", "--org", host["org"], "--project", host["project"], "--repository", host["repo"],
                 "--status", "all", "--top", "10000", "--query", q, "-o", "json"], check=False)
        if r.returncode:
            sys.exit(f"PR_FETCH_FAILED ado: {r.stderr.strip()[:400]}")
        out = []
        for p in json.loads(r.stdout or "[]"):
            out.append({"id": p["id"], "src": (p["src"] or "").removeprefix("refs/heads/"), "tgt": (p["tgt"] or "").removeprefix("refs/heads/"),
                        "status": p["status"], "draft": bool(p["draft"]), "head": p["head"] or "", "who": p["name"] or p["login"] or "",
                        "by": {x.lower() for x in (p["name"], p["login"]) if x}})
        return out
    if host["kind"] == "github":
        r = run(["gh", "pr", "list", "-R", f"{host['owner']}/{host['repo']}", "--state", "all", "--limit", "10000",
                 "--json", "number,headRefName,baseRefName,state,isDraft,headRefOid,author"], check=False)
        if r.returncode:
            sys.exit(f"PR_FETCH_FAILED github: {r.stderr.strip()[:400]}")
        status = {"OPEN": "active", "MERGED": "completed", "CLOSED": "abandoned"}
        return [{"id": p["number"], "src": p["headRefName"], "tgt": p["baseRefName"], "status": status[p["state"]],
                 "draft": p["isDraft"], "head": p["headRefOid"] or "", "who": (p.get("author") or {}).get("login", ""),
                 "by": {(p.get("author") or {}).get("login", "").lower()} - {""}}
                for p in json.loads(r.stdout or "[]")]
    return []


def load_prs_file(path):
    """PR list from a JSON file (fixtures, or a host the script cannot query): [{id, src, tgt, status, draft, head, who}]."""
    out = []
    for p in json.load(open(path)):
        p = dict(p)
        p["by"] = {p.get("who", "").lower()} - {""}
        out.append(p)
    return out


def pr_commit_ids(host, pr_id):
    if host["kind"] == "ado":
        r = run(["az", "devops", "invoke", "--org", host["org"], "--area", "git", "--resource", "pullRequestCommits",
                 "--route-parameters", f"project={host['project']}", f"repositoryId={host['repo']}", f"pullRequestId={pr_id}",
                 "--query-parameters", "$top=5000", "--api-version", "7.1", "-o", "json"], check=False)
        return {c["commitId"] for c in json.loads(r.stdout or "{}").get("value", [])} if r.returncode == 0 else None
    if host["kind"] == "github":
        r = run(["gh", "pr", "view", str(pr_id), "-R", f"{host['owner']}/{host['repo']}", "--json", "commits"], check=False)
        return {c["oid"] for c in json.loads(r.stdout or "{}").get("commits", [])} if r.returncode == 0 else None
    return None


# --- plan ---------------------------------------------------------------------------------------

def identities(repo, extra, host):
    ids = {x.lower() for x in extra}
    for key in ("user.name", "user.email"):
        v = git(repo, "config", key, check=False).stdout.strip()
        if v:
            ids.add(v.lower())
    ids |= {v.lower() for v in git(repo, "config", "--get-all", "branch-cleanup.me", check=False).stdout.splitlines() if v.strip()}
    if host["kind"] == "github":
        login = run(["gh", "api", "user", "--jq", ".login"], check=False).stdout.strip()
        if login:
            ids.add(login.lower())
    return ids


def unique_count(repo, sha, safe_refs):
    stdin = "\n".join([sha] + [f"^{r}" for r in safe_refs]) + "\n"
    r = subprocess.run(["git", "-C", repo, "rev-list", "--no-merges", "--count", "--stdin"], input=stdin, capture_output=True, text=True)
    return int(r.stdout.strip() or 0)


def cmd_plan(a):
    repo = git(a.repo, "rev-parse", "--show-toplevel").stdout.strip()
    git(repo, "fetch", "--prune", "--quiet", "origin")
    head = git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD", check=False)
    if head.returncode:
        git(repo, "remote", "set-head", "origin", "--auto")
        head = git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    default_ref = head.stdout.strip()                    # origin/main
    default = default_ref.removeprefix("origin/")
    host = detect_host(git(repo, "remote", "get-url", "origin").stdout, a.org, a.project)
    if a.prs_file:
        host = {**host, "kind": "file", "file": a.prs_file}
        prs = load_prs_file(a.prs_file)
    else:
        prs = fetch_prs(host)
    me = identities(repo, a.me or [], host)
    mk = "!" if host["kind"] == "ado" else "#"

    by_src, active_targets = {}, {}
    for p in prs:
        by_src.setdefault(p["src"], []).append(p)
        if p["status"] == "active":
            active_targets.setdefault(p["tgt"], []).append(p["id"])
    for v in by_src.values():
        v.sort(key=lambda p: p["id"], reverse=True)

    worktrees, cur = {}, None
    for line in git(repo, "worktree", "list", "--porcelain").stdout.splitlines():
        if line.startswith("worktree "):
            cur = line[9:]
        elif line.startswith("branch refs/heads/"):
            worktrees[line[len("branch refs/heads/"):]] = cur

    fmt = "%(refname)%09%(objectname)%09%(committerdate:short)%09%(authorname)%09%(authoremail)%09%(upstream:short)%09%(upstream:track)%09%(contents:subject)"
    rows = []
    for line in git(repo, "for-each-ref", f"--format={fmt}", "refs/heads", "refs/remotes/origin").stdout.splitlines():
        full, sha, date, an, ae, up, track, subject = (line.split("\t") + [""] * 8)[:8]
        if full.startswith("refs/heads/"):
            side, name, ref = "local", full[len("refs/heads/"):], full[len("refs/heads/"):]
        else:
            side, name, ref = "remote", full[len("refs/remotes/origin/"):], full[len("refs/remotes/"):]
            if name == "HEAD" or full == "refs/remotes/origin":
                continue
        rows.append({"side": side, "name": name, "ref": ref, "sha": sha, "date": date, "author": an,
                     "email": ae.strip("<>").lower(), "upstream": up, "track": track, "subject": subject})

    today = dt.date.today()
    for r in rows:
        plist = by_src.get(r["name"], [])
        latest = plist[0] if plist else None
        r["pr"] = {"id": latest["id"], "status": latest["status"], "draft": latest["draft"]} if latest else None
        creators = set().union(*(p["by"] for p in plist)) if plist else set()
        if creators:
            r["mine"] = bool(creators & me)
            r["owner"] = ", ".join(sorted({p["who"] for p in plist} - {""}))
        else:
            # No PR: yours only when you wrote every commit not in the default branch, so a teammate's
            # branch you merged main into, or pushed one fix to, never counts as yours.
            log = git(repo, "log", "--no-merges", "--format=%an%x09%ae", r["sha"], f"^{default_ref}").stdout.splitlines()
            authors = {tuple(line.split("\t")) for line in log} or {(r["author"], r["email"])}
            others = sorted({n for n, e in authors if n.lower() not in me and e.lower() not in me})
            r["mine"] = not others
            r["owner"] = ", ".join(others) if others else r["author"]
        r["recent"] = (today - dt.date.fromisoformat(r["date"])).days <= RECENT_DAYS if r["date"] else False
        r["group"], r["reason"] = None, ""

        def keep(reason):
            r["group"], r["reason"] = "keep", reason

        if r["name"] == default or r["name"].startswith(PROTECTED_PREFIXES):
            keep("protected branch")
        elif not r["mine"]:
            keep(f"not yours: {r['owner']}")
        elif r["side"] == "local" and r["name"] in worktrees:
            keep(f"checked out at {worktrees[r['name']]}")
        elif any(p["status"] == "active" for p in plist):
            keep("PR " + ", ".join(f"{mk}{p['id']}{' (draft)' if p['draft'] else ''}" for p in plist if p["status"] == "active") + " active")
        elif r["name"] in active_targets:
            keep("target of active PR " + ", ".join(f"{mk}{i}" for i in active_targets[r["name"]]))

    # A remote twin of a branch kept for a worktree stays too.
    kept_local_wt = {r["name"] for r in rows if r["side"] == "local" and r["group"] == "keep" and r["reason"].startswith("checked out")}
    for r in rows:
        if r["group"] is None and r["side"] == "remote" and r["name"] in kept_local_wt:
            r["group"], r["reason"] = "keep", "its local branch has a worktree"

    commit_cache = {}
    for r in rows:
        if r["group"]:
            continue
        if ok(repo, "merge-base", "--is-ancestor", r["sha"], default_ref):
            r["group"], r["reason"] = "landed", f"in {default}"
            continue
        pr = r["pr"]
        if pr and pr["status"] == "completed":
            head_sha = next(p["head"] for p in by_src[r["name"]] if p["id"] == pr["id"])
            if head_sha and ok(repo, "cat-file", "-e", head_sha):
                inside = ok(repo, "merge-base", "--is-ancestor", r["sha"], head_sha)
                after = 0 if inside else int(git(repo, "rev-list", "--no-merges", "--count", r["sha"], f"^{head_sha}").stdout.strip())
            else:
                if pr["id"] not in commit_cache:
                    commit_cache[pr["id"]] = pr_commit_ids(host, pr["id"])
                ids = commit_cache[pr["id"]]
                inside = ids is not None and r["sha"] in ids
                after = None
            if inside:
                r["group"], r["reason"] = "landed", f"PR {mk}{pr['id']} completed"
            else:
                r["group"] = "unique"
                r["reason"] = f"PR {mk}{pr['id']} completed, then {after} more commit(s)" if after else f"tip not in completed PR {mk}{pr['id']}"
            continue
        if pr and pr["status"] == "abandoned":
            r["group"], r["reason"] = "abandoned", f"PR {mk}{pr['id']} abandoned"
            if r["side"] == "local" and "ahead" in r["track"]:
                r["reason"] += f"; {r['track']} vs its remote, never pushed"
            continue

    # No PR: covered when every commit already sits on a ref that stays or that landed.
    safe = [default_ref] + [r["ref"] for r in rows if r["group"] in ("keep", "landed")]
    for r in rows:
        if r["group"]:
            continue
        twin = f"origin/{r['name']}" if r["side"] == "local" else r["name"]
        n = unique_count(repo, r["sha"], [s for s in safe if s not in (r["ref"], twin)])
        if n == 0:
            r["group"], r["reason"] = "covered", "no PR; every commit is on a branch that stays or landed"
        else:
            r["group"], r["reason"] = "unique", f"no PR; {n} commit(s) found nowhere else"

    plan = {"repo": repo, "default": default, "host": host, "identities": sorted(me), "created": dt.datetime.now().isoformat(timespec="seconds"), "rows": rows}
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(plan, f, indent=1)
    print_summary(plan)
    print(f"\nplan={os.path.abspath(a.out)}")


def print_summary(plan):
    rows = plan["rows"]
    print(f"repo={plan['repo']} default={plan['default']} host={plan['host']['kind']} prs-checked={'yes' if plan['host']['kind'] != 'none' else 'NO'}")
    print("identities=" + ", ".join(plan["identities"]))
    for side in ("local", "remote"):
        print(f"\n## {side}")
        for g in STATUS_ORDER:
            sel = [r for r in rows if r["side"] == side and r["group"] == g]
            if not sel:
                continue
            print(f"### {g} ({len(sel)})")
            for r in sorted(sel, key=lambda r: r["name"]):
                extra = f" | {r['date']} \"{r['subject'][:70]}\"{' | RECENT' if r['recent'] else ''}" if g == "unique" else ""
                print(f"- {r['name']} | {r['reason']}{extra}")


# --- apply --------------------------------------------------------------------------------------

def artifact_dir(repo):
    common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()
    base = os.environ.get("AGENT_ARTIFACTS_DIR") or os.path.expanduser("~/.cache/agent-artifacts")
    return os.path.join(base, os.path.basename(os.path.dirname(common)))


def cmd_apply(a):
    plan = json.load(open(a.plan))
    repo = plan["repo"]
    groups = set(a.groups.split(","))
    sides = set(a.sides.split(","))
    if "keep" in groups or not groups <= set(STATUS_ORDER) or not sides <= {"local", "remote"}:
        sys.exit("bad --groups or --sides (keep can never be deleted)")
    git(repo, "fetch", "--prune", "--quiet", "origin")
    current = {line[len("branch refs/heads/"):] for line in git(repo, "worktree", "list", "--porcelain").stdout.splitlines() if line.startswith("branch refs/heads/")}

    todo, moved, by_you = [], [], 0
    for r in plan["rows"]:
        if r["side"] not in sides or r["group"] not in groups:
            continue
        if r["name"] in a.skip:
            by_you += 1
            continue
        full = f"refs/heads/{r['name']}" if r["side"] == "local" else f"refs/remotes/origin/{r['name']}"
        now = git(repo, "rev-parse", "--verify", "--quiet", full, check=False).stdout.strip()
        if now != r["sha"]:
            moved.append(f"{r['side']} {r['name']}: {'gone' if not now else 'moved'} since the plan")
        elif r["side"] == "local" and r["name"] in current:
            moved.append(f"local {r['name']}: now checked out in a worktree")
        else:
            todo.append(r)

    local = [r for r in todo if r["side"] == "local"]
    remote = [r for r in todo if r["side"] == "remote"]
    print(f"selected local={len(local)} remote={len(remote)} skipped-by-you={by_you} changed-since-plan={len(moved)}")
    for m in moved:
        print(f"  changed: {m}")
    if not todo:
        print("nothing to delete")
        return
    if not a.apply:
        for r in todo:
            print(f"  would delete {r['side']} {r['name']} ({r['group']})")
        print(f"dry run: add --apply to delete; the backup will go to {artifact_dir(repo)}/")
        return

    out_dir = artifact_dir(repo)
    os.makedirs(out_dir, exist_ok=True)
    backup = os.path.join(out_dir, f"branch-cleanup-{dt.datetime.now():%Y-%m-%d-%H%M%S}.tsv")
    with open(backup, "x") as f:
        f.write("# local: git branch <name> <sha>   remote: git push origin <sha>:refs/heads/<name>\n")
        f.write("side\tname\tsha\tgroup\treason\n")
        for r in todo:
            f.write(f"{r['side']}\t{r['name']}\t{r['sha']}\t{r['group']}\t{r['reason']}\n")
    print(f"backup={backup}")

    if local:
        res = git(repo, "branch", "-D", *[r["name"] for r in local], check=False)
        print(f"local: exit={res.returncode} deleted={res.stdout.count('Deleted branch')}")
        if res.stderr.strip():
            print(res.stderr.strip())
    for i in range(0, len(remote), PUSH_BATCH):
        batch = remote[i:i + PUSH_BATCH]
        cmd = ["git", "-C", repo, "push", "origin"]
        cmd += [f"--force-with-lease=refs/heads/{r['name']}:{r['sha']}" for r in batch]
        cmd += [f":refs/heads/{r['name']}" for r in batch]
        res = run(cmd, check=False)
        print(f"remote batch {i // PUSH_BATCH + 1}: exit={res.returncode} deleted={res.stderr.count('[deleted]')}")
        for line in res.stderr.splitlines():
            if "rejected" in line or "error" in line.lower() or "fatal" in line.lower():
                print("  " + line.strip())

    git(repo, "fetch", "--prune", "--quiet", "origin")
    left = []
    for r in todo:
        full = f"refs/heads/{r['name']}" if r["side"] == "local" else f"refs/remotes/origin/{r['name']}"
        if ok(repo, "rev-parse", "--verify", "--quiet", full):
            left.append(f"{r['side']} {r['name']}")
    print(f"verified: {len(todo) - len(left)} of {len(todo)} gone")
    for x in left:
        print(f"  still there: {x}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan", help="classify branches and write a plan file")
    p.add_argument("repo")
    p.add_argument("--out", required=True)
    p.add_argument("--org", help="Azure DevOps org URL (default: from the origin remote)")
    p.add_argument("--project", help="Azure DevOps project (default: from the origin remote)")
    p.add_argument("--me", action="append", help="extra name or email that counts as you (repeatable)")
    p.add_argument("--prs-file", help="read the PR list from this JSON file instead of the host")
    p.set_defaults(fn=cmd_plan)
    q = sub.add_parser("apply", help="delete the approved groups of a plan (dry run without --apply)")
    q.add_argument("plan")
    q.add_argument("--groups", required=True)
    q.add_argument("--sides", required=True)
    q.add_argument("--skip", action="append", default=[], help="branch name to leave alone on both sides (repeatable)")
    q.add_argument("--apply", action="store_true")
    q.set_defaults(fn=cmd_apply)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
