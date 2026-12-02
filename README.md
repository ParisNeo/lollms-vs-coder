# Lollms VS Coder: Sovereign Engineering for Everyone

[![Version](https://img.shields.io/github/v/release/ParisNeo/lollms-vs-coder?logo=github&style=flat-square)](https://github.com/ParisNeo/lollms-vs-coder/releases) 
[![License](https://img.shields.io/github/license/ParisNeo/lollms-vs-coder?style=flat-square)](https://github.com/ParisNeo/lollms-vs-coder/blob/main/LICENSE) 
[![Languages](https://img.shields.io/github/languages/top/ParisNeo/lollms-vs-coder?style=flat-square)](https://github.com/ParisNeo/lollms-vs-coder) 

**Lollms VS Coder** is your local-first, sovereign AI engineering partner. Built around a unified **Assistant with Composable Autonomy Levels**, Lollms gives you granular, deterministic control over every step—from manual diff review to full autonomous scouting, patching, and code execution—without unpredictable "black-box agent" loops.

Now available in **English, French, Spanish, German, Arabic, and Chinese (Simplified)**! 🌍

<img width="1024" height="1536" alt="image" src="https://github.com/user-attachments/assets/33e7223a-14e9-413a-99d0-756b01171968" />


---

## 🏗️ Choose Your Pathway

Lollms is designed to adapt to your style, not force you into ours.

### 📐 The Architect (Control & Precision)
For those who know exactly what they want and need to understand the *why*.
- **Surgical HUD**: Analyze individual functions for architectural risks.
- **Context Pinning**: Tell the AI exactly which files to look at and which to ignore.
- **Guardian Protocol**: Watch the AI work and verify every self-healing step it takes.

### ⚡ Composable Autonomy (Speed Without Surprises)
Instead of a rigid, all-or-nothing "Agent Mode", Lollms lets you dial in the exact autonomy level you want right from the HUD:
- **📚 Call Librarian First**: Automatically scout the codebase, inspect dependencies, and lock the exact files needed before coding.
- **📝 Auto-Apply Patches**: Automatically apply and verify `<file>` mutations on disk with built-in self-correction.
- **🔍 Auto-Execute Scouting**: Let the assistant run `grep`, `show_symbol`, `load_structure`, `unmute_files`, and `sparql` queries across turns.
- **💻 Allow Code Issuing & ⚡ Auto-Execute Code**: Run shell, Python, or Node scripts in a sandboxed `.lollms/scripts` workflow and feed stdout/stderr back to the AI.
- **🏁 Require Explicit End Tag**: Keep the assistant working across turns until the entire task is verified complete (`</end>`).

---

## ⚔️ The 2026 Landscape: Lollms vs. The World

In an era of generic AI "Copilots," Lollms provides **Sovereignty, Structural Intelligence, and Verifiable Autonomy**.

| Feature | Lollms VS Coder | Cursor / Windsurf | GitHub Copilot |
| :--- | :--- | :--- | :--- |
| **Philosophy** | **Operator** (Verify & Fix) | Assistant (Suggest) | Assistant (Suggest) |
| **Compute** | 🏠/☁️ **Hybrid (Ollama/Groq)** | ☁️ Cloud (MANDATORY) | ☁️ Cloud (MANDATORY) |
| **Vision** | 📊 **Interactive Call Graphs** | ❌ Text only | ❌ Text only |
| **Data Privacy** | 🔒 **Zero Telemetry** | ⚠️ "Privacy Mode" opt-in | ❌ High Telemetry |
| **Protocol** | 🛡️ **Guardian (Self-Healing)** | ❌ Manual Fixes | ❌ Manual Fixes |
| **Memory** | 🧠 **Infinite Project DNA** | ⚠️ RAG Indexing only | ⚠️ Org-level only |

---

## 🚀 The Lollms Edge: Why choose us?

### 1. 🎭 Expert Personalities (Your Team of Specialists)
Lollms doesn't just "chat." It allows you to summon a specific **Expert Persona**. 
- **Vibe Coder?** Summon the **Pragmatist** to get things running fast.
- **Security Pro?** Switch to the **Security Auditor** for a deep vulnerability scan.
- **Embedded Expert?** Invoke the **STM32 Specialist** to handle register-level logic.
You can even build your own custom personas to fit your unique project vibe.

### 2. 💎 Modular Skills (The Source of Truth)
Stop relying on the AI's "hallucination-prone" general knowledge. **Lollms Skills** are atomic, verified knowledge capsules. 
- **Diamond Protocol**: When a skill is active (e.g., "FastAPI 2026 standards"), the AI prioritizes the skill's documentation over its internal training data.
- **Global & Local**: Keep project-specific protocols (e.g., "Our Team's naming convention") in your local library, and share core coding patterns across all your projects via the global library.
- **Agent Integration**: When the Lead Architect delegates tasks, it can explicitly "equip" sub-agents with specific skills to ensure perfect compliance.

### 3. 🛡️ The "Guardian" Protocol (Self-Healing Code)
Lollms doesn't just write code and hope it works. When the **Architect** applies changes, the **Guardian** immediately scans for functional errors using the VS Code engine. If an error is found, the AI spawns a **Repair Mission** autonomously, fixing logic or "ghost" imports *before* you even review the result.

### 2. 📊 Structural Intelligence (The HUD, Incremental Graph & SPARQL CONSTRUCT)
Stop navigating blindly. Lollms provides three layers of high-performance, real-time architectural vision:
- **Sovereign Background & Incremental Code Graph**: The complete workspace structure is parsed once silently in the background on startup. When you save, create, or delete files, Lollms performs ultra-fast, local incremental updates on only the affected nodes and edges—preventing full rebuild freezes and keeping the workspace model instantly fresh.
- **Upgraded SPARQL-lite & CONSTRUCT Engine**: Run expressive queries (e.g. `SELECT ?x WHERE { ?x imports 'auth.ts' }`) or construct customized relational subgraphs using `CONSTRUCT` queries!
- **Surgical Subgraph Isolation & Visualization**: Executing a `CONSTRUCT` query highlights the matched sub-architectures (like a pure function call graph or inheritance trees) with a distinctive, glowing neon-cyan layout (`path-node` and `path-edge` styles). You can instantly isolate and render only this constructed graph with one click from the Actions menu.
- **The Surgical HUD**: A high-speed, inline analyzer. Click the ✨ **Lollms HUD** button above any function to instantly see its architectural risks and potential bugs without leaving the code.

### 3. 🏛️ Unified Code Knowledge & The 3-Stage Workflow
Standard AI chat suffers from context drift and disconnected sub-agents. Lollms introduces a unified **Assistant** operating across three sequential stages for every task, grounded in **`KNOWLEDGE.md`**:

#### 🪜 The 3-Stage Assistant Protocol
1. **Stage 1: Fully Agentic Code Discovery (Autonomous & Fast)**:
   - Analyzes what context is needed.
   - **Fast-Path**: If all needed files are already loaded (`[C]`), immediately proceeds to Stage 2 Plan without burning extra turns.
   - **Discovery**: Autonomously loads sections (`<load_knowledge>`), unrolls files (`<unmute_files>`, `<add_files_to_context>`), peeks slices, or queries SPARQL. Zero user button clicks required!
   - **Subtask Chunking**: If files exceed the context budget, automatically partitions the task into sequential subtasks.
2. **Stage 2: Architectural Plan & User Acknowledgment Gate (Zero Code)**:
   - Presents files to change, exact modifications, security audit, UX, new imports (typing, pathlib, etc.), and complexity.
   - Formulates `<lollms_form>` for user decisions if options exist.
   - Waits for human acknowledgment before writing any code. Strictly **NO `<file>` tags allowed**.
3. **Stage 3: Verified Code Implementation**:
   - The **ONLY** phase where `<file>` tags are allowed (`write`, `patch`, `update_symbol`).
   - Triggered upon user confirmation. If this was a subtask, it announces completion and transitions to the next part.

### 4. 🧬 Project DNA (Automated Standards)
Lollms can extract a "DNA" profile of your project (naming conventions, folder patterns, tech stack). It saves this to **Project Memory**, ensuring the AI understands your project's unique identity across all discussions.

---

## 🏗️ Sovereign Architecture (The Lollms Engine)

Lollms operates on a unique **Multi-Agent / Tiered Memory** stack designed for industrial-grade reliability.

### 🧠 Tiered Neural Memory
Lollms mimics human cognition with a **Tiered Recursive Language Model (RLM)**:
*   **Tier 1 (Active)**: Immediate technical discoveries (e.g., "The database is running on port 5432").
*   **Tier 2 (Latent)**: Searchable handles to archived knowledge.
*   **The Dream Cycle**: An automated background process that "decays" obsolete information and reinforces critical architectural decisions, keeping your context window focused on what matters.

## 🛡️ The Guardian Protocol (Self-Healing)
The system follows a strict **Reason-Act-Verify** loop. When code is generated, the Guardian triggers a real-time diagnostic scan. If errors (linting, missing imports) are found, the agent automatically enters a **Self-Heal** loop to patch the file until it is verified clean.

## 🔌 Infrastructure Resilience & Privacy
If a built-in tool (e.g., `read_file`, `grep_search`) crashes due to an internal extension bug:
1. **Budget Protection**: The tool is immediately blacklisted for the current session. The agent is forbidden from retrying it to save your context and money.
2. **Sovereign Reporting**: No telemetry is sent. Instead, a **"🛡️ Report this Bug"** button appears.
3. **Manual Review**: Clicking report scrubs your local paths, copies a sanitized diagnostic to your clipboard, and opens GitHub/Discord for you to paste the report manually.

### 👥 Hybrid Agent Hierarchy
Tasks are delegated through a chain of command:
*   **Lead Architect**: Mission planning and reasoning.
*   **Librarian**: Context window management and dependency scouting.
*   **The Verifier**: Critical audit and regression checking.

---

## ⚖️ Why Unified Assistant + Composable Autonomy Beats Rival Apps

Rival AI editors (Cursor, Windsurf, Copilot) force a binary split between a passive chat box and an opaque "Agent Mode" that burns tokens, mutates unseen files, and gets stuck in doom loops. **Lollms VS Coder** eliminates that split:

1. **One Unified Assistant, 5 Independent Autonomy Switches**: Toggle **Librarian**, **Auto-Apply**, **Auto-Scouting**, **Code Execution**, and **Explicit End Tag** independently. You can run 100% manual review, 100% autonomous multi-turn execution, or any hybrid in between.
2. **Strict Grounding & Context Budget Protection**: The AI is forbidden from modifying files not loaded in `[C]`. When context grows large, Lollms automatically compacts history, shrinks cold files to structure/symbols, or splits work into sequential phases.
3. **File Repair Studio (Guardian)**: Diagnostic/linter errors route to the dedicated **File Repair Studio** with per-file splitting, `show_tree`/`grep`/`peek_files` scouting, and interactive diff review.
4. **Total Sovereignty & Zero Telemetry**: Run 100% locally (Ollama, LoLLMs, llama.cpp) or with your own cloud keys—no vendor lock-in, no telemetry, and full `.lollms` workspace transparency.

---

## 🌟 Key Features

| Feature                  | Description                                                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🎭 **Expert Personas**     | Over 10+ built-in professional roles (Architect, Embedded Expert, Security Lead, etc.) that change the AI's logic, tone, and technical priorities.                      |
| 💎 **Skills Library**      | A modular library of verified code patterns, API docs, and standards. Acts as a "Source of Truth" that overrides generic model behavior.                                |
| 🤖 **Autonomous Agent**      | Give the AI a complex objective, and it will generate and execute a multi-step plan, including creating files, writing code, running commands, and self-correcting.      |
| **Infrastructure Circuit Breaker**|  Automatically detects and blacklists broken extension tools to prevent infinite loops and protect your token budget.| 
| **Surgical Intelligence**      | Both the Quick Companion (Ctrl+Shift+L) and File Inspector automatically use the **Architecture Graph** to pull in direct dependencies for context. If the AI needs more info, it can perform a "Second Run" escalation using keyword search.      |

| 📊 **Architecture Graph**  | Visualize your project structure with interactive call graphs and class diagrams. Features a background-managed, incremental index and a SPARQL `CONSTRUCT` sub-graph visualizer with glowing path isolation. |
| 🛡️ **Guardian Audit**       | Background self-healing loop. The AI automatically detects and repairs linting or import errors in generated code before finalizing tasks.                             |
| ⚡ **Quick Edit Companion**  | A lightweight, floating window for fast code edits, explanations, or questions without leaving your current context (Ctrl+Shift+L).                                     |
| 🏛️ **Code Knowledge**       | Unified `KNOWLEDGE.md` system replacing findings and briefings with an Abstract, frequency-scored Index `[N]`, and dynamic 30% uncollapsing. |
| 🧠 **Smart Context**         | A sidebar file tree lets you precisely control which files the AI can "see." Includes **🔍 Definitions-Only** mode to save tokens while keeping API visibility. |
| 📝 **Smart Edits**           | Apply AI-generated code directly to your files with a single click, supporting both full-file updates and Aider-style SEARCH/REPLACE patching.                        |
| 🚀 **Run & Monitor**      | Execute your application in the background with one click from any assistant message. Intelligently parses, sanitizes, and deduplicates outputs and custom log files, then automatically reprompts the LLM. |
| 🕵️ **Commit Inspector**      | Analyze git commits for security vulnerabilities, bugs, and code quality issues with a single click.                                                                    |
| 📓 **Jupyter Integration**   | Enhance your data science workflow with tools to generate, explain, visualize, and fix notebook cells.                                                                  |

---

## 🚀 Installation & Setup

1.  Install [lollms-vs-coder](https://marketplace.visualstudio.com/items?itemName=parisneo.lollms-vs-coder) from the Visual Studio Marketplace.
2.  Open the Lollms sidebar in VS Code (click the Lollms icon in the activity bar).
3.  In the **Navigation** view, click the **<span class="codicon codicon-gear"></span> Settings** item to open the configuration panel.
4.  Enter your Lollms API Host (e.g., `http://localhost:9642` or your local Ollama address) and select your desired model.

---

## 💬 Standard Discussions

The **Lollms Chat** is your central hub for interacting with the AI.

*   **Start a Chat**: Click the `+` icon in the **Discussions** sidebar view.
*   **Manage Context**: Use the **AI Context Files** view to control what the AI sees:
    *   **✅ Included**: The AI reads the full file content.
    *   **🔍 Definitions**: The AI sees the file structure (classes/functions) but not implementation details.
    *   **📄 Tree-Only**: The AI sees the file path but not the content (saves tokens).
    *   **🚫 Excluded**: The file is hidden from the AI.
*   **Code Knowledge**: Access the unified **`KNOWLEDGE.md`** through the HUD to inspect the Abstract, access scores, and uncollapsed sections.
*   **Attach Files**: Click the paperclip icon or drag & drop images and documents directly into the chat area.

---

## 🛠️ Discussion Tools & Thinking Mode

### ⚡ Dialing In Autonomy (HUD Automation Menu)
Click the **⚡ Auto / 🛠️ Manual Mode** badge in the HUD to toggle any combination of:
- **📚 Call Librarian First** for multi-phase architectural scouting.
- **📝 Auto-Apply Patches** for hands-free disk updates.
- **🔍 Auto-Execute Scouting** for autonomous `grep`, `show_symbol`, `load_structure`, and `sparql` lookups.
- **💻 Allow Code Issuing / ⚡ Auto-Execute Code** for automated test/script verification.

### 🧠 Activate Thinking Mode
For complex tasks that require deep logic, enable **Thinking Mode**.
1.  Open **Discussion Settings (⚙️)**.
2.  Select your reasoning budget and watch the AI contemplate the best path before writing a single line.

### 🧬 Memory Tiers (Persistent Project DNA)
Toggle **🧬 Memory Tiers** in the HUD **Tools** menu to enable tiered project memory. When active, the Assistant automatically recalls relevant project facts and saves important architectural discoveries or bug lessons for future sessions using `<project_memory>` tags.

- **Dual-Layer Context**: 
  - **Limbic System**: Recent successes and critical failures are injected directly into every prompt for immediate recall.
  - **Neocortex**: An organized hierarchical library of thousands of project facts. The Genie can "browse" its own deep memory if it hits a wall.
- **Importance Weighting**: High-use facts grow stronger. Obsolete information "decays" and moves to deep storage, keeping the context lean and focused.
- **Memory-to-Skill Promotion**: Found a technical truth that applies to multiple projects? Use the **Promote to Skill** button in the Memory Manager to turn a project fact into a permanent Global Skill.
- **Error Awareness**: When the Genie makes a mistake, it records the failure. If it tries to do the same thing again, a "Reflexive Guard" blocks the action and forces a new strategy.
- **Success Reflection**: Every time the Genie fixes a hard bug, it reflects on *why* the fix worked. It then saves this "Technical Lesson" to your **Project Memory** automatically.
- **Internal REPL (The Brain)**: The Genie has access to an internal Python lab where it can search through its own **Skills** and **Memories** using code to find the perfect solution for your current task.
- **Project Evolution**: Over time, your digital Genie becomes a specialist in *your* specific codebase, avoiding your project's unique pitfalls.

---

### 🌍 Web Search & Research Agent
Toggle **Web Search** in the settings to allow the AI to browse the internet. When enabled, Lollms spawns a specialized **Research Librarian** to verify facts or read library documentation.

---

## 📝 Applying Code Changes

When the AI generates code, it provides interactive buttons to apply the changes directly to your project.

### 1. Full File Updates
If the AI generates a `File: path/to/file.ext` block:
*   Click **⚙️ Apply to File**.
*   A diff view will open, allowing you to review the changes before saving.

### 2. Diff / Patching (Aider Format)
Lollms excels at **SEARCH/REPLACE** blocks. This is the safest way to modify existing files without losing your local changes.
*   Click **⚙️ Apply Patch**.
*   The **Guardian Protocol** will automatically verify the change doesn't introduce syntax errors.

### 3. Insert / Replace
*   **Insert**: Inserts the code block at your current cursor position in the active editor.
*   **Replace**: Replaces your current selection with the generated code.

---

## ⚡ The Companion Panel (Quick Edit)

Press `Ctrl+Shift+L` (or `Cmd+Shift+L` on Mac) to open the **Companion Panel**. This is a persistent, floating window designed for rapid iteration.

*   **Context Aware**: Automatically tracks your active editor selection.
*   **Attach/Detach**: Pin the companion to a specific file or selection to keep the context fixed while you navigate other files.

---

## 📓 Jupyter Notebook Integration

Lollms VS Coder supercharges your `.ipynb` notebooks with context-aware AI tools found in the cell toolbar:

*   **$(book) Educative Notebook**: Generates a comprehensive, step-by-step notebook on a topic.
*   **$(sparkle) Enhance**: Refactors and improves the code in the current cell.
*   **$(graph) Visualize**: Generates code to visualize the data in the cell's output.
*   **$(debug-restart) Fix Error**: If a cell execution fails, a "Fix with Lollms" button appears to analyze and fix the error.

---

## 🛠️ Assistant Scouting & Execution Tags

With composable autonomy enabled, the Assistant can use structured XML tags to scout, mutate, and verify your codebase:

| Category | Tags |
| :--- | :--- |
| **Context & Scouting** | `<show_tree />`, `<grep>`, `<peek_files>`, `<show_symbol>`, `<load_structure>`, `<manage_symbols>`, `<unmute_files>`, `<mute_files>` |
| **File Mutations** | `<file path="..." action="write\|patch\|update_symbol\|delete_code">`, `<delete_files>` |
| **Execution & Testing** | `<execute_code lang="bash\|python\|node">`, `<run_tests>` |
| **Architecture & Knowledge** | `<sparql>`, `<query_architecture>`, `<mission_briefing>`, `<record_insight>` |
| **User Interaction** | `<lollms_form>`, `<user_instruction>` |

---

## Contributing

Contributions, issues, and feature requests are welcome! Feel free to check the [issues page](https://github.com/parisneo/lollms-vs-coder/issues).

---

## License

This project is licensed under the Apache-2.0 License - see the [LICENSE](https://github.com/ParisNeo/lollms-vs-coder/blob/main/LICENSE) file for details.
