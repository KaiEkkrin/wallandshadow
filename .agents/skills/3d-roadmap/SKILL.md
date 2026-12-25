---
name: 3d-roadmap
description: >-
  Use this skill when checking progress on the 3D maps epic (#440), finding the
  next unblocked sub-issue to work on, or preparing a PR for a 3D maps sub-issue.
---

# 3D Maps Roadmap Workflow (#440)

All 3D map work is tracked as native GitHub sub-issues of `#440` with label `3d-maps`, grouped into phase milestones (`3D Maps — Phase 0` through `Phase 4`), and connected via GitHub's native `blocked_by` dependency graph.

## Find Ready (Unblocked) Sub-Issues

Run this command to list open `3d-maps` sub-issues and see which ones have zero open blockers:

```bash
python3 -c '
import json, subprocess
subs = json.loads(subprocess.check_output(["gh", "api", "repos/KaiEkkrin/wallandshadow/issues/440/sub_issues", "--paginate"]))
for s in subs:
    if s["state"] != "open":
        continue
    deps = json.loads(subprocess.check_output(["gh", "api", f"repos/KaiEkkrin/wallandshadow/issues/{s[\"number\"]}/dependencies/blocked_by"]))
    open_blockers = [f"#{d[\"number\"]}" for d in deps if d["state"] == "open"]
    status = "READY" if not open_blockers else "BLOCKED by " + ", ".join(open_blockers)
    ms = (s.get("milestone") or {}).get("title", "")
    print(f"#{s[\"number\"]} [{status}] ({ms}) — {s[\"title\"]}")
'
```

## Before Opening a PR for a Sub-Issue

1. Verify all acceptance criteria in the sub-issue body.
2. Run the matching verification commands from `was-web/`:
   - Client/shared changes: `npm run typecheck && npm run lint && npm test && npm run test:shared && npm run build && npm run test:smoke`
   - Server/schema changes: `npm run test:server` (and `cd server && npm run lint && npm run build`)
3. Reference `Closes #<sub-issue>` and `Part of #440` in the PR description so closing the PR automatically unblocks downstream issues in the dependency graph.
