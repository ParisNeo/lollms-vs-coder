
# Harness Hardening — Post-Mortem: Removing `edit_code` / `generate_code`

> **Outcome:** The two legacy code-mutation tools were ultimately removed and verified
> (0 dangling imports, both files deleted, 0 live references). The LLM now has a single
> mutation surface: `<file action="write|patch|update_symbol|delete_code">`.
> This document records **why it took far more rounds than it should have**, and the
> concrete harness changes that will collapse similar tasks to a handful of turns.

---

## 1. What actually ate the time (root causes, ranked)

### 1.1 Empty / truncated tool output (the dominant tax)
`execute_command`, `execute_python_script`, and PowerShell `Select-String` repeatedly
returned **empty stdout** or were silently compacted. Each empty result forced a re-probe,
and re-probes themselves got compacted after the fact — so the model **lost the evidence it
had just gathered** and re-ran equivalent commands. This single defect accounts for the
majority of wasted rounds.

Symptoms observed:
- `SELECT-STRING` pipelines that printed nothing (quoting / pattern escaping issues in
  PowerShell, or output swallowed).
- `execute_python_script` returning `(empty)` even for trivial `print()` scripts
  (heredoc/quoting corruption of the script body before execution).
- In-chat `grep`/`show_file` output rendered but then **compacted away** ("Earlier turn
  tool output compacted to save context tokens") within 1–2 turns, so findings had to be
  re-derived.

### 1.2 Scouting sub-agents returned nothing
`<spawn_subagent>` runs that tried to run read-only scouting came back with **empty
reports** (the sub-agent's own `show_file`/grep returned empty — same root cause as 1.1
inside the child loop). Delegation therefore *added* rounds instead of saving them, and we
fell back to doing the scouting inline.

### 1.3 Legacy tool still "present" in guidance, absent in reality
Even after the tools stopped being exercised, `edit_code` / `generate_code` survived as
**narration in prompt/agent-profile docstrings** (79 textual hits). The model kept reading
"use `edit_code` for surgical patches" and **emitting tool calls that no longer existed** or
hesitating, producing confusing no-op rounds.

### 1.4 No single source of truth for "is this tool registered?"
There was no one call the model could make to answer *"what tools are actually offered right
now?"*. We verified registration by **reading `builtins/index.ts` by hand** and separately
grepping for imports — multiple overlapping checks because no authoritative assertion existed.

### 1.5 Mutation-persistence doubt
There is a known risk (recorded standard) that `<file>` auto-apply can report success but not
persist. That uncertainty caused extra verification writes and re-reads.

---

## 2. Targeted harness enhancements (priority order)

### P0 — Make tool output reliable and durable  *(kills ~60–70% of the wasted time)*

1. **Non-empty guarantee on execute tools.**
   When `execute_command` / `execute_python_script` complete with **zero bytes of stdout and
   zero stderr**, the harness must return an explicit sentinel line, never an empty string:
   `[LOLLMS_EXEC] exited rc=0 | stdout EMPTY | stderr EMPTY`. Empty is currently
   indistinguishable from "output was dropped"; the sentinel removes that ambiguity.

2. **Echo the command/script that actually ran.**
   Prefix every execute result with a one-line `[LOLLMS_EXEC] CMD: <first 120 chars>` so a
   quoting/escaping mangling (the Python heredoc and PowerShell pattern failures here) is
   **visible in the result** instead of invisible.

3. **Stop compacting the most recent tool outputs.**
   The compactor must **never** reduce tool-result turns from the **last N=2** assistant
   turns. (See `context_compression_discussion` memory — Tier 0 keeps latest 2 turns; this
   must be absolute for raw tool stdout specifically, which is the highest-value-per-token
   content during a debug loop.)

4. **Truncate, don't drop, long tool output.**
   For large outputs, keep **head+tail windows** (e.g., first 80 / last 80 lines with a
   `… N lines elided …` marker) rather than dropping the whole block. Applies to `grep`,
   `Select-String`, and `execute_*`.

5. **Fix PowerShell/heredoc quoting at the source.**
   `execute_python_script` should write the script body to a temp `.py` file **verbatim**
   (no shell interpolation) and invoke `python <file>`, mirroring the existing Windows
   `.ps1` wrapper rule. Regexes containing quotes must never pass through multiple shell
   layers.

### P1 — Make delegation actually save rounds

6. **Sub-agent "empty report" guard + retry.**
   If a sub-agent returns an empty/thin report **and** it made zero successful tool calls,
   the harness should retry the subtask **inline in the parent** (or re-spawn with a blunt
   "your tools returned nothing; re-run using `<execute_command>` with node") rather than
   returning silence. A silent sub-agent is worse than no sub-agent.

7. **Give sub-agents the same execute-reliability fixes.** Delegation inherits 1.1; fixing
   P0 fixes children too.

### P2 — Kill guidance drift (single source of truth)

8. **Registry introspection tool / note.**
   Add a cheap, always-available way to assert the live tool set, e.g. an
   `[LOLLMS_TOOLS] registered: a,b,c…` line injected once per session (or a `list_tools`
   builtin). One authoritative answer replaces hand-reading `index.ts`.

9. **Purge legacy narration from all prompt/agent-profile text.**
   Scrub `edit_code` / `generate_code` from docstrings, agent profiles, and the mission
   doctrine so the model never reads about tools that don't exist. Keep the *concept*
   ("SEARCH/REPLACE within `<file action="patch">`") but never a bare tool name.

10. **Guard against re-introduction.**
    Add a lightweight CI/lint assertion: **no `editCodeTool`/`generateCodeTool` in
    `allTools`, no import of `editCode`/`generateCode`.** This makes the migration sticky
    and fails fast if someone re-adds it.

### P3 — Trust the writes

11. **Post-apply persistence assertion.**
    After a `<file action="write|patch|…">` on a file, the harness verifies the on-disk
    mtime/size changed and **surfaces a `[LOLLMS_WRITE] applied=OK path=…` line** (or an
    explicit `applied=FAILED` that auto-falls-back to a direct write). This retires the
    "did it actually persist?" doubt that caused redundant re-reads.

---

## 3. Process fix (model-side discipline)

These are prompt-level rules that would have shortened *this* session even without code
changes; they should be promoted into the working doctrine:

- **Ban redundant re-probe:** after an empty result, change the *method* (node -e vs
  Select-String vs temp-file) **once** and, if still empty, escalate to a single combined
  probe — never loop the same command.
- **One combined probe, not many micro-greps.** Batch all pattern/path/line interrogations
  into a single `node -e` that prints a labelled report (as finally done successfully here).
- **Verify-by-symptom:** confirm the end state with the **shortest possible assertion**
  (imports=0, list contents, file exists) instead of re-reading large files.

---

## 4. Expected impact

| Defect | Before | After P0–P3 |
|---|---|---|
| Empty tool output re-probes | many wasted rounds | sentinel + echo removes ambiguity (≈0 recovery loops) |
| Lost evidence via compaction | re-derived facts | last-2 tool turns + head/tail kept |
| Sub-agent silence | delegation added rounds | guard + inline fallback |
| Guidance drift | phantom tool calls | single source of truth + CI guard |
| Write doubt | redundant reads | `[LOLLMS_WRITE]` assertion |

Net: the same "remove legacy tools" task should complete in a **single scouting + single
edit + single verification** sequence (≈3–5 tool turns) instead of ~40.
