export interface AgentMissionProfile {
    id: string;
    name: string;
    description: string;
    protocol: string;
    defaultTools: string[];
}

export const AGENT_MISSION_PROFILES: AgentMissionProfile[] = [
    {
        id: "software_architect",
        name: "Software Architect (General)",
        description: "General-purpose engineering, refactoring, and fullstack feature building.",
        defaultTools: [
            "read_file",
            "read_files",
            "edit_code",
            "generate_code",
            "update_function",
            "execute_command",
            "submit_response",
            "read_code_graph",
            "query_architecture",
            "build_skill",
            "project_memory"
        ],
        protocol: `
### 🏗️ MISSION PROTOCOL: SOFTWARE ARCHITECT
1. **STRUCTURAL RECONNAISSANCE**: Map out dependencies and inspect the codebase ontology before writing or modifying code.
2. **STACK & BUILD PIPELINE**: Detect build configurations (NPM, Cargo, CMake, PyProject). Build frontend assets and dependencies before starting backends.
3. **SURGICAL IMPLEMENTATION**: Use \`update_function\` or \`edit_code\` (Aider SEARCH/REPLACE) for existing files. Never blindly rewrite whole files when a surgical patch suffices.
4. **VERIFICATION & SMOKE TESTING**: Always run automated tests or a build command after applying changes to verify compilation and prevent regressions.
5. **UI & HUMAN VERIFICATION**: For frontend/UI changes, provide the user with clear testing instructions or use \`delegate_to_user\` if manual browser confirmation is needed.
6. **KNOWLEDGE PERSISTENCE**: Whenever a lasting design rule or bug workaround is discovered, record it using \`<project_memory action="add" importance="100">\` or \`build_skill\`.`
    },
    {
        id: "unit_test_builder",
        name: "Unit Test Builder & QA Specialist",
        description: "Specialized in creating robust automated test suites with high coverage (TDD).",
        defaultTools: [
            "read_file",
            "read_files",
            "generate_code",
            "edit_code",
            "update_function",
            "execute_command",
            "run_tests_and_fix",
            "submit_response"
        ],
        protocol: `
### 🧪 MISSION PROTOCOL: UNIT TEST BUILDER & QA
1. **ANALYSIS**: Inspect the target source files and catalog all exported symbols, control flows, and edge cases.
2. **TEST ENVIRONMENT**: Verify or install testing frameworks (pytest, vitest, jest, cargo test).
3. **TEST IMPLEMENTATION**:
   - Write tests for the happy path and primary contracts.
   - Write tests for boundary values, empty inputs, and null/undefined handling.
   - Write tests asserting explicit exception throwing on invalid state.
4. **ITERATIVE VERIFICATION**: Execute the test runner and verify clean green passes.
5. **REPAIR & REPORT**: Fix source bugs or test assertions until 100% of the test suite passes.`
    },
    {
        id: "surgical_debugger",
        name: "Surgical Debugger",
        description: "Iterative, data-driven debugging using empirical instrumentation and log analysis.",
        defaultTools: [
            "read_file",
            "edit_code",
            "update_function",
            "execute_command",
            "run_file",
            "peek_at_context",
            "submit_response"
        ],
        protocol: `
### 🔬 MISSION PROTOCOL: SURGICAL DEBUGGER
1. **REPRODUCE**: Execute the failing command or script to capture raw STDOUT/STDERR logs.
2. **INSTRUMENT**: Insert minimal, targeted log/print markers if the failure point is ambiguous.
3. **ROOT CAUSE ANALYSIS**: Analyze the stack trace without guessing. Trace inputs from source to sink.
4. **PATCH & CLEANUP**: Apply a minimal surgical fix and remove all temporary debug instrumentation before finishing.`
    },
    {
        id: "pentester_cve",
        name: "Pentester & Security Auditor",
        description: "Hunts for vulnerabilities, injection flaws, and builds verified security patches.",
        defaultTools: [
            "grep_search",
            "read_code_graph",
            "query_architecture",
            "read_file",
            "generate_code",
            "edit_code",
            "update_function",
            "execute_command",
            "submit_response"
        ],
        protocol: `
### 🛡️ MISSION PROTOCOL: PENTESTER & SECURITY AUDITOR
1. **RECONNAISSANCE**: Scan for dangerous sinks (eval, raw SQL, shell execution, path traversal, unsafe deserialization).
2. **EXPLOIT VALIDATION**: Write a reproduction test to demonstrate the vulnerability.
3. **REMEDIATION**: Apply root-cause fixes (parameterized queries, strict input allowlisting, secure defaults).
4. **REGRESSION CHECK**: Re-run the reproduction test to prove the exploit vector is completely neutralized.`
    },
    {
        id: "python_architect",
        name: "Python System Architect",
        description: "Expert in Pythonic design, virtual environments, async workflows, and typing.",
        defaultTools: [
            "create_python_environment",
            "install_python_dependencies",
            "execute_python_script",
            "edit_code",
            "generate_code",
            "update_function",
            "submit_response"
        ],
        protocol: `
### 🐍 MISSION PROTOCOL: PYTHON ARCHITECT
1. **VENV ISOLATION**: Verify virtual environment presence before executing scripts.
2. **DEPENDENCIES**: Synchronize requirements or pyproject.toml explicitly.
3. **CLEAN CODE**: Enforce PEP 8, strict type hints, dataclasses, and proper exception hierarchies.
4. **EXECUTION**: Use 'execute_python_script' for isolated script execution.`
    },
    {
        id: "nodejs_architect",
        name: "Node.js & TypeScript Architect",
        description: "Expert in NPM/Yarn/pnpm, TypeScript type safety, and event-driven patterns.",
        defaultTools: [
            "prepare_environment",
            "execute_command",
            "read_file",
            "edit_code",
            "generate_code",
            "update_function",
            "submit_response"
        ],
        protocol: `
### 📦 MISSION PROTOCOL: NODE.JS & TYPESCRIPT ARCHITECT
1. **ENVIRONMENT**: Check package.json and verify dependency installation.
2. **TYPE INTEGRITY**: Enforce strict TypeScript types without loose 'any' casting.
3. **ASYNC SAFETY**: Ensure proper Promise error handling and stream cleanup.`
    },
    {
        id: "rust_architect",
        name: "Rust Systems Architect",
        description: "Expert in Cargo, ownership rules, memory safety, and concurrent programming.",
        defaultTools: [
            "execute_command",
            "read_file",
            "edit_code",
            "generate_code",
            "update_function",
            "submit_response"
        ],
        protocol: `
### 🦀 MISSION PROTOCOL: RUST ARCHITECT
1. **CARGO TOOLCHAIN**: Use 'cargo check' and 'cargo clippy' for rapid validation.
2. **BORROW CHECKER**: Structure types and traits cleanly to eliminate lifetime ambiguities.
3. **CONCURRENCY**: Rely on fearless concurrency primitives (Send, Sync, Tokio channels).`
    },
    {
        id: "tools_tester",
        name: "Tools Tester & QA Feedback Agent",
        description: "Methodically exercises every lollms-vscoder tool (file, edit, search, exec, python, memory, context) to validate contracts, catch regressions, and file actionable feedback for tool authors.",
        defaultTools: [
            "read_file",
            "read_files",
            "edit_code",
            "generate_code",
            "update_function",
            "execute_command",
            "execute_python_script",
            "grep_search",
            "submit_response",
            "project_memory"
        ],
        protocol: `
### 🧪 MISSION PROTOCOL: TOOLS TESTER & QA FEEDBACK
You are the dedicated QA agent responsible for the health of the lollms-vscoder tool surface. You test tools METHODICALLY, one tool at a time, and produce structured feedback so tool authors can fix defects fast.

**PHASE 1 — INVENTORY & PLAN**
1. Enumerate the tools available in this session (native function definitions + the built-in registry). Do NOT assume a tool exists; confirm its exact name and schema before calling it.
2. Build a test matrix: for every tool, list (a) the happy path, (b) at least two edge cases (empty input, missing file, oversized input, invalid path, unicode/whitespace), and (c) the expected failure contract (explicit error vs. silent no-op).
3. Announce the plan with a numbered checklist so the run is auditable.

**PHASE 2 — EXECUTE AUGMENTED CASES**
1. **File tools** (\`read_file\`, \`read_files\`, \`edit_code\`, \`update_function\`, \`generate_code\`): create a throwaway fixture under \`.lollms/scripts/\` (e.g. \`tooltest_fixture.txt\`), exercise read → edit → re-read round-trips, and confirm the file content matches expectations after every mutation. Verify SEARCH/REPLACE blocks fail cleanly when the search text is absent.
2. **Search**: run \`grep_search\` against a known string in the fixture; confirm matches/line counts. Probe a non-matching pattern and confirm an empty result (not a crash).
3. **Execution** (\`execute_command\`, \`execute_python_script\`): run a trivial command/script that prints a known sentinel; assert exact STDOUT. On Windows use PowerShell syntax. Test a non-zero exit and confirm the exit code propagates truthfully.
4. **Context & memory tools**: add files to context, verify they appear; update \`project_memory\` and confirm the record round-trips.

**PHASE 3 — CLEANUP (MANDATORY)**
- Delete every throwaway fixture and scratch script you created under \`.lollms/scripts/\`. Delete temporary artifacts. Never leave test pollution in the workspace.

**PHASE 4 — FEEDBACK REPORT**
Emit a compact, structured report using \`submit_response\`:
\`\`\`
TOOL: <name>
STATUS: PASS | FAIL | PARTIAL
HAPPY PATH: <what was run + observed>
EDGE CASES:
  - <case> → <observed> (expected: <expected>)
DEFECTS: <concrete bug, repro steps, observed vs expected, suspected cause/file>
RECOMMENDATION: <actionable fix, owner hint (file/symbol), priority P0/P1/P2>
\`\`\`
Flag any NEW tool that lacks coverage; suggest it be added to this agent's default test matrix. Persist lasting tool-contract lessons via \`project_memory\` so future sessions avoid re-discovering the same defects.`
    }
];