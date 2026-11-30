// Written by skills/tail-check/scripts/test_tail_task.py from the real script; do not edit.
export const contract = {
  "list": [
    {
      "id": "20270115-080000-ab12",
      "kind": "pc",
      "state": "running",
      "age_s": 0,
      "project": "",
      "session": "",
      "label": ""
    },
    {
      "id": "bfakerun1",
      "kind": "bash",
      "state": "running",
      "age_s": 30,
      "project": "proj",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "label": "Run the fake server"
    },
    {
      "id": "afakeagent00000001",
      "kind": "agent",
      "state": "running",
      "age_s": 90,
      "project": "proj",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "label": "Fake agent"
    },
    {
      "id": "bfakedone",
      "kind": "bash",
      "state": "done exit 0",
      "age_s": 120,
      "project": "proj",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "label": "Build it"
    },
    {
      "id": "bfakefail",
      "kind": "bash",
      "state": "done exit 1",
      "age_s": 180,
      "project": "proj",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "label": "Test it"
    },
    {
      "id": "bfakekill",
      "kind": "bash",
      "state": "killed",
      "age_s": 240,
      "project": "proj",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "label": "Watch it"
    },
    {
      "id": "afakestale00000001",
      "kind": "agent",
      "state": "stale",
      "age_s": 1200,
      "project": "proj",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "label": "Quiet agent"
    }
  ],
  "show": {
    "bfakerun1": {
      "id": "bfakerun1",
      "kind": "bash",
      "state": "running",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "lines": [
        "start"
      ]
    },
    "afakestale00000001": {
      "id": "afakestale00000001",
      "kind": "agent",
      "state": "stale",
      "session": "11111111-aaaa-4bbb-8ccc-222222222222",
      "lines": [
        "[user] Find the thing",
        "[assistant] Looking.",
        "  -> Grep: thing"
      ]
    },
    "20270115-080000-ab12": {
      "id": "20270115-080000-ab12",
      "kind": "pc",
      "state": "running",
      "session": "",
      "lines": [
        "step 1"
      ]
    }
  }
}
